import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import config from "../db/mikro-orm.config";
import { createSqsClient, ensureFifoQueue, queueArn } from "../infrastructure/sqs/sqs.client";
import { CreateWalletUseCase } from "../application/create-wallet";
import { ReconciliationService } from "../application/reconciliation";

let orm: MikroORM;
let sqs: SQSClient;
let create: CreateWalletUseCase;
let recon: ReconciliationService;
const suffix = randomUUID().slice(0, 8);
const names = {
    TEST_QUEUE: `test-multi-${suffix}.fifo`,
    TEST_DLQ: `test-multi-dlq-${suffix}.fifo`,
    TEST_EVENTS: `test-multi-events-${suffix}.fifo`,
};
let queueUrl: string;
const procs: ReturnType<typeof Bun.spawn>[] = [];

beforeAll(async () => {
    orm = await MikroORM.init(config);
    sqs = createSqsClient();
    create = new CreateWalletUseCase(orm.em);
    recon = new ReconciliationService(orm.em);
    const dlqUrl = await ensureFifoQueue(sqs, names.TEST_DLQ);
    queueUrl = await ensureFifoQueue(sqs, names.TEST_QUEUE, {
        VisibilityTimeout: "5",
        RedrivePolicy: JSON.stringify({ deadLetterTargetArn: await queueArn(sqs, dlqUrl), maxReceiveCount: "5" }),
    });
});
afterAll(async () => {
    for (const p of procs) p.kill("SIGKILL");
    await orm.close();
});

/** Sobe uma instância e espera ela dizer READY. */
async function spawnInstance() {
    const proc = Bun.spawn(["bun", "run", "src/testing/instance.ts"], {
        env: { ...process.env, ...names },
        stdout: "pipe",
        stderr: "inherit",
    });
    procs.push(proc);
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let out = "";
    const deadline = Date.now() + 30_000;
    while (!out.includes("READY")) {
        if (Date.now() > deadline) throw new Error("instância não ficou READY");
        const { value, done } = await reader.read();
        if (done) throw new Error("instância encerrou antes de ficar READY");
        out += decoder.decode(value);
    }
    reader.releaseLock();
    return proc;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function enqueueBets(walletId: string, playerId: string, n: number, amount: string) {
    for (let i = 0; i < n; i++) {
        const ext = randomUUID();
        await sqs.send(new SendMessageCommand({
            QueueUrl: queueUrl,
            MessageGroupId: `${walletId}-${i}`, // grupos distintos: instâncias processam em paralelo
            MessageDeduplicationId: randomUUID(),
            MessageBody: JSON.stringify({
                messageId: randomUUID(), type: "WagerTransactionRequested", occurredAt: new Date().toISOString(),
                data: {
                    providerId: "prov", externalTransactionId: ext, idempotencyKey: `prov:${ext}`,
                    playerId, walletId, roundId: "r1", gameId: "g1", kind: "BET",
                    money: { amount, currency: "BRL" },
                },
            }),
        }));
    }
}

async function waitForProcessed(walletId: string, expected: number, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const [{ n }] = await orm.em.getConnection().execute<{ n: number }[]>(
            "SELECT count(*)::int AS n FROM wager_transactions WHERE wallet_id = ? AND kind = 'BET'", [walletId],
        );
        if (n >= expected) return;
        await wait(500);
    }
    throw new Error("timeout aguardando processamento");
}

describe("Múltiplas instâncias reais (processos separados)", () => {
    it("3 instâncias disputando a mesma wallet: nunca negativo e ledger consistente", async () => {
        const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" } });
        await Promise.all([spawnInstance(), spawnInstance(), spawnInstance()]);

        await enqueueBets(w.id, w.playerId, 30, "10.00"); // 30 x 10 contra saldo 100
        await waitForProcessed(w.id, 30);

        const [{ balance }] = await orm.em.getConnection().execute<{ balance: string }[]>(
            "SELECT balance FROM wallets WHERE id = ?", [w.id]);
        const [{ ok }] = await orm.em.getConnection().execute<{ ok: number }[]>(
            "SELECT count(*)::int AS ok FROM wager_transactions WHERE wallet_id = ? AND kind = 'BET' AND status = 'PROCESSED'", [w.id]);

        expect(ok).toBe(10);          // exatamente 10 apostas cabem em 100
        expect(balance).toBe("0.00"); // nunca negativo
        const r = await recon.reconcile(w.id);
        expect(r.consistent).toBe(true);
        expect(r.checkedEntries).toBe(11); // OPENING + 10 débitos
    }, 90_000);

    it("instância morta com SIGKILL no meio do processamento: sistema converge sem duplicar", async () => {
        const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "1000.00", currency: "BRL" } });
        const [a, b] = await Promise.all([spawnInstance(), spawnInstance()]);

        await enqueueBets(w.id, w.playerId, 40, "10.00");
        await wait(1500);
        a.kill("SIGKILL"); // queda abrupta, sem limpeza
        await waitForProcessed(w.id, 40, 90_000); // a sobrevivente assume (visibility timeout)

        const r = await recon.reconcile(w.id);
        expect(r.storedBalance.amount).toBe("600.00"); // 40 x 10 debitados exatamente uma vez
        expect(r.consistent).toBe(true);
        b.kill("SIGTERM");
    }, 120_000);

    it("reinício completo do serviço: estado final consistente", async () => {
        const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "500.00", currency: "BRL" } });
        const first = await spawnInstance();
        await enqueueBets(w.id, w.playerId, 20, "10.00");
        await wait(1000);
        first.kill("SIGKILL"); // derruba tudo no meio

        await spawnInstance(); // sobe de novo
        await waitForProcessed(w.id, 20, 90_000);

        const r = await recon.reconcile(w.id);
        expect(r.storedBalance.amount).toBe("300.00");
        expect(r.consistent).toBe(true);
    }, 120_000);
});