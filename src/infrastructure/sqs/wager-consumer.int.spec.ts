import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import { SQSClient, SendMessageCommand, ReceiveMessageCommand } from "@aws-sdk/client-sqs";
import config from "../../db/mikro-orm.config";
import { createSqsClient, ensureFifoQueue, queueArn } from "./sqs.client";
import { WagerConsumer } from "./wager-consumer";
import { SubmitTransactionUseCase } from "../../application/submit-transaction";
import { CreateWalletUseCase } from "../../application/create-wallet";
import { WalletRepository } from "../persistence/repositories";

let orm: MikroORM;
let sqs: SQSClient;
let queueUrl: string;
let dlqUrl: string;
let consumer: WagerConsumer;
let create: CreateWalletUseCase;

beforeAll(async () => {
  orm = await MikroORM.init(config);
  sqs = createSqsClient();
  create = new CreateWalletUseCase(orm.em);
  const suffix = randomUUID().slice(0, 8);
  dlqUrl = await ensureFifoQueue(sqs, `test-dlq-${suffix}.fifo`);
  queueUrl = await ensureFifoQueue(sqs, `test-wager-${suffix}.fifo`, {
    VisibilityTimeout: "1",
    RedrivePolicy: JSON.stringify({ deadLetterTargetArn: await queueArn(sqs, dlqUrl), maxReceiveCount: "5" }),
  });
  consumer = new WagerConsumer(orm.em, sqs, new SubmitTransactionUseCase(orm.em), queueUrl, dlqUrl, { waitSeconds: 1 });
});
afterAll(async () => { await orm.close(); });

type W = { id: string; playerId: string };
const newWallet = (balance: string): Promise<W> =>
  create.execute({ playerId: randomUUID(), initialBalance: { amount: balance, currency: "BRL" } });

const envelope = (w: W, amount: string, messageId = randomUUID(), ext = randomUUID()) => ({
  messageId, type: "WagerTransactionRequested", occurredAt: new Date().toISOString(),
  data: {
    providerId: "prov", externalTransactionId: ext, idempotencyKey: `prov:${ext}`,
    playerId: w.playerId, walletId: w.id, roundId: "r1", gameId: "g1", kind: "BET",
    money: { amount, currency: "BRL" },
  },
});

const send = (body: string, group: string, dedup = randomUUID()) =>
  sqs.send(new SendMessageCommand({
    QueueUrl: queueUrl, MessageBody: body, MessageGroupId: group, MessageDeduplicationId: dedup,
  }));

/** Faz polling até tratar `count` mensagens (o long polling pode voltar vazio). */
async function pump(count: number, opts: { skipAck?: boolean } = {}): Promise<number> {
  let handled = 0;
  for (let i = 0; i < 10 && handled < count; i++) handled += await consumer.pollOnce(opts);
  return handled;
}

const balanceOf = async (id: string) =>
  (await new WalletRepository(orm.em.fork()).findById(id))!.balance.toString();

describe("WagerConsumer (SQS + PostgreSQL reais)", () => {
  it("processa a mensagem, debita e registra a inbox", async () => {
    const w = await newWallet("100.00");
    const env = envelope(w, "30.00");
    await send(JSON.stringify(env), w.id);
    expect(await pump(1)).toBe(1);
    expect(await balanceOf(w.id)).toBe("70.00");
    const [{ n }] = await orm.em.getConnection().execute<{ n: number }[]>(
      "SELECT count(*)::int AS n FROM inbox_messages WHERE message_id = ? AND processed_at IS NOT NULL",
      [env.messageId],
    );
    expect(n).toBe(1);
  });

  it("processo morre depois do commit e antes do ack: redelivery não duplica o débito", async () => {
    const w = await newWallet("100.00");
    await send(JSON.stringify(envelope(w, "30.00")), w.id);
    await pump(1, { skipAck: true });              // commit feito, ack não
    expect(await balanceOf(w.id)).toBe("70.00");
    await new Promise((r) => setTimeout(r, 1500)); // visibility timeout expira
    await pump(1);                                 // redelivery
    expect(await balanceOf(w.id)).toBe("70.00");
  });

  it("mesmo messageId enviado duas vezes tem efeito único", async () => {
    const w = await newWallet("100.00");
    const body = JSON.stringify(envelope(w, "30.00"));
    await send(body, w.id);
    await send(body, w.id); // dedup ids diferentes: o SQS entrega as duas
    await pump(2);
    expect(await balanceOf(w.id)).toBe("70.00");
  });

  it("payload inválido vai para a DLQ", async () => {
    await send("nao-e-json", "grupo-invalido");
    await pump(1);
    let body: string | undefined;
    for (let i = 0; i < 5 && !body; i++) {
      const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: dlqUrl, WaitTimeSeconds: 1 }));
      body = r.Messages?.[0]?.Body;
    }
    expect(body).toBe("nao-e-json");
  });

  it("BET sem saldo é rejeição de negócio: persistida e confirmada, sem DLQ", async () => {
    const w = await newWallet("10.00");
    const env = envelope(w, "50.00");
    await send(JSON.stringify(env), w.id);
    await pump(1);
    const [row] = await orm.em.getConnection().execute<{ status: string; failure_code: string }[]>(
      "SELECT status, failure_code FROM wager_transactions WHERE idempotency_key = ?",
      [env.data.idempotencyKey],
    );
    expect(row!.status).toBe("REJECTED");
    expect(row!.failure_code).toBe("INSUFFICIENT_FUNDS");
    expect(await balanceOf(w.id)).toBe("10.00");
  });
});