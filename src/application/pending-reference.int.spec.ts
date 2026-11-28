import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { CreateWalletUseCase } from "./create-wallet";
import { SubmitTransactionUseCase, SubmitTransactionInput } from "./submit-transaction";
import { PendingReferenceWorker } from "../infrastructure/pending-reference-worker";
import { WagerTransactionStatus as S } from "../domain/wager-transaction";

let orm: MikroORM;
let create: CreateWalletUseCase;
let submit: SubmitTransactionUseCase;
let worker: PendingReferenceWorker;

beforeAll(async () => {
  orm = await MikroORM.init(config);
  create = new CreateWalletUseCase(orm.em);
  submit = new SubmitTransactionUseCase(orm.em);
  worker = new PendingReferenceWorker(orm.em, submit);
});
afterAll(async () => { await orm.close(); });

const mk = (w: { id: string; playerId: string }, o: Partial<SubmitTransactionInput>): SubmitTransactionInput => {
  const ext = randomUUID();
  return {
    idempotencyKey: `prov:${ext}`, providerId: "prov", externalTransactionId: ext,
    playerId: w.playerId, walletId: w.id, roundId: "r1", gameId: "g1", kind: "BET",
    money: { amount: "30.00", currency: "BRL" }, ...o,
  };
};

const makeDue = (id: string) => orm.em.getConnection().execute(
  "UPDATE wager_transactions SET next_reference_attempt_at = now() - interval '1 second' WHERE id = ?", [id],
);
const statusOf = async (id: string) => (await orm.em.getConnection().execute<{ status: string; failure_code: string | null }[]>(
  "SELECT status, failure_code FROM wager_transactions WHERE id = ?", [id]))[0]!;

describe("Worker de PENDING_REFERENCE", () => {
  it("REFUND chega antes da BET: fica pendente e é aplicado quando a BET chega", async () => {
    const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" } });
    const betExt = randomUUID();

    const refund = await submit.execute(mk(w, { kind: "REFUND", referenceExternalTransactionId: betExt }));
    expect(refund.status).toBe(S.PendingReference);

    await submit.execute(mk(w, { externalTransactionId: betExt, idempotencyKey: `prov:${betExt}` })); // saldo 70
    await makeDue(refund.transactionId);
    await worker.runOnce();

    expect((await statusOf(refund.transactionId)).status).toBe("PROCESSED");
    const [{ balance }] = await orm.em.getConnection().execute<{ balance: string }[]>(
      "SELECT balance FROM wallets WHERE id = ?", [w.id]);
    expect(balance).toBe("100.00");
  });

  it("referência que nunca chega: rejeitada com REFERENCE_NOT_FOUND ao esgotar as tentativas", async () => {
    const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" } });
    const r = await submit.execute(mk(w, { kind: "ROLLBACK", referenceExternalTransactionId: "nunca-chega" }));
    for (let i = 0; i < 8; i++) {
      await makeDue(r.transactionId);
      await worker.runOnce();
    }
    const s = await statusOf(r.transactionId);
    expect(s.status).toBe("REJECTED");
    expect(s.failure_code).toBe("REFERENCE_NOT_FOUND");
  });

  it("dois workers simultâneos: a reversão é aplicada uma única vez", async () => {
    const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" } });
    const betExt = randomUUID();
    const refund = await submit.execute(mk(w, { kind: "REFUND", referenceExternalTransactionId: betExt }));
    await submit.execute(mk(w, { externalTransactionId: betExt, idempotencyKey: `prov:${betExt}` }));
    await makeDue(refund.transactionId);
    const w2 = new PendingReferenceWorker(orm.em, submit);
    await Promise.all([worker.runOnce(), w2.runOnce()]);
    const [{ balance }] = await orm.em.getConnection().execute<{ balance: string }[]>(
      "SELECT balance FROM wallets WHERE id = ?", [w.id]);
    expect(balance).toBe("100.00");
  });
});