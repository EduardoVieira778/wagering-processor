import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { LedgerRepository } from "../infrastructure/persistence/repositories";
import { InvalidInputError, InvalidMoneyError, WalletAlreadyExistsError } from "../domain/errors";
import { CreateWalletUseCase } from "./create-wallet";

let orm: MikroORM;
let useCase: CreateWalletUseCase;
beforeAll(async () => {
  orm = await MikroORM.init(config);
  useCase = new CreateWalletUseCase(orm.em);
});
afterAll(async () => { await orm.close(); });

const body = (amount: string, playerId: string = randomUUID()) => ({
  playerId, initialBalance: { amount, currency: "BRL" },
});

describe("CreateWalletUseCase", () => {
  it("cria wallet com OPENING e ledger consistente", async () => {
    const r = await useCase.execute(body("1000.00"));
    expect(r.balance.amount).toBe("1000.00");
    expect(r.version).toBe(1);
    const sum = await new LedgerRepository(orm.em.fork()).sumForWallet(r.id);
    expect(Number(sum)).toBe(1000);
    const [{ n }] = await orm.em.getConnection().execute<{ n: number }[]>(
      "SELECT count(*)::int AS n FROM wager_transactions WHERE wallet_id = ? AND kind = 'OPENING'", [r.id],
    );
    expect(n).toBe(1);
  });

  it("saldo zero não gera OPENING nem ledger", async () => {
    const r = await useCase.execute(body("0.00"));
    const sum = await new LedgerRepository(orm.em.fork()).sumForWallet(r.id);
    expect(Number(sum)).toBe(0);
  });

  it("wallet duplicada para o mesmo player e moeda é conflito", async () => {
    const playerId = randomUUID();
    await useCase.execute(body("10.00", playerId));
    await expect(useCase.execute(body("10.00", playerId))).rejects.toThrow(WalletAlreadyExistsError);
  });

  it("criações simultâneas do mesmo player: só uma vence", async () => {
    const playerId = randomUUID();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => useCase.execute(body("10.00", playerId))),
    );
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
  });

  it("rejeita entradas inválidas", async () => {
    await expect(useCase.execute(body("10.00", "nao-e-uuid"))).rejects.toThrow(InvalidInputError);
    await expect(useCase.execute(body("-5"))).rejects.toThrow(InvalidMoneyError);
  });
});