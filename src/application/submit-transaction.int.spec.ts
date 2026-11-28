import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { Money } from "../domain/money";
import { Wallet } from "../domain/wallet";
import { IdempotencyConflictError } from "../domain/errors";
import { FailureCode } from "../domain/failure-code";
import { WagerTransactionStatus as S } from "../domain/wager-transaction";
import { WalletRepository, LedgerRepository } from "../infrastructure/persistence/repositories";
import { OutboxMessageRow } from "../infrastructure/persistence/schemas";
import { SubmitTransactionUseCase, SubmitTransactionInput } from "./submit-transaction";

let orm: MikroORM;
let useCase: SubmitTransactionUseCase;

beforeAll(async () => {
    orm = await MikroORM.init(config);
    useCase = new SubmitTransactionUseCase(orm.em);
});
afterAll(async () => { await orm.close(); });

const brl = (a: string) => Money.from({ amount: a, currency: "BRL" });

async function createWallet(balance = "100.00") {
    const w = Wallet.open({ id: randomUUID(), playerId: randomUUID(), initialBalance: brl(balance) });
    await orm.em.fork().transactional(async (em) => { new WalletRepository(em).insert(w); });
    return { walletId: w.id, playerId: w.playerId, initial: balance };
}

function input(
    w: { walletId: string; playerId: string },
    o: Partial<SubmitTransactionInput> = {},
): SubmitTransactionInput {
    const ext = randomUUID();
    return {
        idempotencyKey: `prov:${ext}`, providerId: "prov", externalTransactionId: ext,
        playerId: w.playerId, walletId: w.walletId, roundId: "r1", gameId: "g1",
        kind: "BET", money: { amount: "80.00", currency: "BRL" }, ...o,
    };
}

async function state(walletId: string, initial: string) {
    const wallet = await new WalletRepository(orm.em.fork()).findById(walletId);
    const sum = await new LedgerRepository(orm.em.fork()).sumForWallet(walletId);
    const [{ n }] = await orm.em.getConnection().execute<{ n: number }[]>(
        "SELECT count(*)::int AS n FROM wallet_ledger_entries WHERE wallet_id = ?", [walletId],
    );
    return {
        balance: wallet!.balance.toString(),
        entries: n,
        // invariante: saldo == saldo inicial + soma do ledger
        reconstructed: brl(initial).add(Money.from({ amount: sum.replace("-", ""), currency: "BRL" })
            .negate().negate()).toString(),
        sum,
    };
}

describe("SubmitTransactionUseCase (concorrência, banco real)", () => {
    it("a mesma aposta 50x em paralelo gera um único débito", async () => {
        const w = await createWallet("100.00");
        const same = input(w);
        const results = await Promise.all(Array.from({ length: 50 }, () => useCase.execute(same)));

        expect(results.every((r) => r.status === S.Processed)).toBe(true);
        expect(results.filter((r) => !r.idempotentReplay).length).toBe(1);
        expect(new Set(results.map((r) => r.transactionId)).size).toBe(1);

        const s = await state(w.walletId, w.initial);
        expect(s.balance).toBe("20.00");
        expect(s.entries).toBe(1);
        expect(Number(s.sum)).toBe(-80);
    });

    it("cenário obrigatório: 100 BRL, duas apostas de 80 simultâneas", async () => {
        const w = await createWallet("100.00");
        const [a, b] = await Promise.all([useCase.execute(input(w)), useCase.execute(input(w))]);
        const all = [a, b];

        expect(all.filter((r) => r.status === S.Processed).length).toBe(1);
        const rejected = all.filter((r) => r.status === S.Rejected);
        expect(rejected.length).toBe(1);
        expect(rejected[0]!.failureCode).toBe(FailureCode.InsufficientFunds);

        const s = await state(w.walletId, w.initial);
        expect(s.balance).toBe("20.00");
        expect(s.entries).toBe(1);
    });

    it("apostas distintas na mesma wallet: nunca fica negativo", async () => {
        const w = await createWallet("100.00");
        const results = await Promise.all(
            Array.from({ length: 30 }, () => useCase.execute(input(w, { money: { amount: "10.00", currency: "BRL" } }))),
        );
        expect(results.filter((r) => r.status === S.Processed).length).toBe(10);
        const s = await state(w.walletId, w.initial);
        expect(s.balance).toBe("0.00");
        expect(s.entries).toBe(10);
    });

    it("wallets distintas em paralelo", async () => {
        const wallets = await Promise.all(Array.from({ length: 10 }, () => createWallet("100.00")));
        const results = await Promise.all(wallets.map((w) => useCase.execute(input(w))));
        expect(results.every((r) => r.status === S.Processed)).toBe(true);
    });

    it("mesma key com payload diferente é conflito, não replay", async () => {
        const w = await createWallet("100.00");
        const first = input(w);
        await useCase.execute(first);
        const changed = { ...first, money: { amount: "10.00", currency: "BRL" } };
        await expect(useCase.execute(changed)).rejects.toThrow(IdempotencyConflictError);
    });

    it("LOSS não move saldo nem gera ledger", async () => {
        const w = await createWallet("100.00");
        const r = await useCase.execute(input(w, { kind: "LOSS" }));
        expect(r.status).toBe(S.Processed);
        const s = await state(w.walletId, w.initial);
        expect(s.balance).toBe("100.00");
        expect(s.entries).toBe(0);
    });

    it("grava o evento na outbox junto com a transação", async () => {
        const w = await createWallet("100.00");
        await useCase.execute(input(w));
        const events = await orm.em.fork().find(OutboxMessageRow, { aggregateId: w.walletId });
        expect(events.map((e) => e.eventType)).toEqual(["WalletBalanceChanged"]);
        expect(events[0]!.publishedAt).toBeNull();
    });

    it("replay devolve o saldo observado na época, não o atual", async () => {
        const w = await createWallet("100.00");
        const first = input(w, { money: { amount: "30.00", currency: "BRL" } });
        const r1 = await useCase.execute(first);
        await useCase.execute(input(w, { money: { amount: "20.00", currency: "BRL" } }));
        const replay = await useCase.execute(first);
        expect(r1.balance.amount).toBe("70.00");
        expect(replay.idempotentReplay).toBe(true);
        expect(replay.balance.amount).toBe("70.00");
    });

      describe("REFUND e ROLLBACK", () => {
    const money = (a: string) => ({ amount: a, currency: "BRL" });

    async function bet(w: { walletId: string; playerId: string }, amount = "30.00", kind = "BET") {
      const i = input(w, { kind, money: money(amount) });
      const r = await useCase.execute(i);
      return { i, r };
    }
    const reversal = (
      w: { walletId: string; playerId: string }, kind: string, refExt: string, amount = "30.00",
    ) => input(w, { kind, money: money(amount), referenceExternalTransactionId: refExt });

    it("REFUND devolve o valor da BET", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w);
      const r = await useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId));
      expect(r.status).toBe(S.Processed);
      expect(r.balance.amount).toBe("100.00");
    });

    it("REFUND duplicado (keys diferentes) é rejeitado: ALREADY_REVERSED", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w);
      await useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId));
      const r2 = await useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId));
      expect(r2.status).toBe(S.Rejected);
      expect(r2.failureCode).toBe(FailureCode.AlreadyReversed);
      expect((await state(w.walletId, w.initial)).balance).toBe("100.00");
    });

    it("ROLLBACK após REFUND da mesma BET também é rejeitado", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w);
      await useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId));
      const r = await useCase.execute(reversal(w, "ROLLBACK", b.i.externalTransactionId));
      expect(r.failureCode).toBe(FailureCode.AlreadyReversed);
    });

    it("dois REFUND simultâneos da mesma BET: só um credita", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w);
      const results = await Promise.all([
        useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId)),
        useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId)),
      ]);
      expect(results.filter((r) => r.status === S.Processed).length).toBe(1);
      expect((await state(w.walletId, w.initial)).balance).toBe("100.00");
    });

    it("ROLLBACK de uma WIN debita", async () => {
      const w = await createWallet("100.00");
      const win = await bet(w, "50.00", "WIN"); // saldo 150
      const r = await useCase.execute(reversal(w, "ROLLBACK", win.i.externalTransactionId, "50.00"));
      expect(r.status).toBe(S.Processed);
      expect(r.balance.amount).toBe("100.00");
    });

    it("ROLLBACK que deixaria saldo negativo: REVERSAL_WOULD_OVERDRAW", async () => {
      const w = await createWallet("0.00");
      const win = await bet(w, "100.00", "WIN"); // saldo 100
      await bet(w, "100.00", "BET"); // saldo 0
      const r = await useCase.execute(reversal(w, "ROLLBACK", win.i.externalTransactionId, "100.00"));
      expect(r.status).toBe(S.Rejected);
      expect(r.failureCode).toBe(FailureCode.ReversalWouldOverdraw);
      expect((await state(w.walletId, w.initial)).balance).toBe("0.00");
    });

    it("valor diferente da referência: REVERSAL_AMOUNT_MISMATCH", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w, "30.00");
      const r = await useCase.execute(reversal(w, "REFUND", b.i.externalTransactionId, "10.00"));
      expect(r.failureCode).toBe(FailureCode.ReversalAmountMismatch);
    });

    it("REFUND de uma WIN: INVALID_REFERENCE_KIND", async () => {
      const w = await createWallet("100.00");
      const win = await bet(w, "30.00", "WIN");
      const r = await useCase.execute(reversal(w, "REFUND", win.i.externalTransactionId));
      expect(r.failureCode).toBe(FailureCode.InvalidReferenceKind);
    });

    it("referência de outra rodada: REFERENCE_MISMATCH", async () => {
      const w = await createWallet("100.00");
      const b = await bet(w);
      const r = await useCase.execute({
        ...reversal(w, "REFUND", b.i.externalTransactionId), roundId: "outra-rodada",
      });
      expect(r.failureCode).toBe(FailureCode.ReferenceMismatch);
    });

    it("referência ausente: PENDING_REFERENCE sem mexer no saldo", async () => {
      const w = await createWallet("100.00");
      const r = await useCase.execute(reversal(w, "REFUND", "nao-existe-ainda"));
      expect(r.status).toBe(S.PendingReference);
      const s = await state(w.walletId, w.initial);
      expect(s.balance).toBe("100.00");
      expect(s.entries).toBe(0);
    });
  });
});