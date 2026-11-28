import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { CreateWalletUseCase } from "./create-wallet";
import { SubmitTransactionUseCase } from "./submit-transaction";
import { ReconciliationService } from "./reconciliation";

let orm: MikroORM;
beforeAll(async () => { orm = await MikroORM.init(config); });
afterAll(async () => { await orm.close(); });

describe("ReconciliationService", () => {
  it("wallet íntegra: consistente e com contagem de lançamentos", async () => {
    const create = new CreateWalletUseCase(orm.em);
    const submit = new SubmitTransactionUseCase(orm.em);
    const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" } });
    const ext = randomUUID();
    await submit.execute({
      idempotencyKey: `prov:${ext}`, providerId: "prov", externalTransactionId: ext,
      playerId: w.playerId, walletId: w.id, roundId: "r", gameId: "g", kind: "BET",
      money: { amount: "40.00", currency: "BRL" },
    });
    const r = await new ReconciliationService(orm.em).reconcile(w.id);
    expect(r.consistent).toBe(true);
    expect(r.storedBalance.amount).toBe("60.00");
    expect(r.calculatedBalance.amount).toBe("60.00");
    expect(r.checkedEntries).toBe(2);
  });

  it("saldo adulterado direto no banco é sinalizado, não corrigido", async () => {
    const create = new CreateWalletUseCase(orm.em);
    const w = await create.execute({ playerId: randomUUID(), initialBalance: { amount: "50.00", currency: "BRL" } });
    await orm.em.getConnection().execute("UPDATE wallets SET balance = 80.00 WHERE id = ?", [w.id]);
    const r = await new ReconciliationService(orm.em).reconcile(w.id);
    expect(r.consistent).toBe(false);
    expect(r.difference.amount).toBe("30.00");
    const [{ balance }] = await orm.em.getConnection().execute<{ balance: string }[]>(
      "SELECT balance FROM wallets WHERE id = ?", [w.id]);
    expect(balance).toBe("80.00"); // não foi corrigido
  });
});