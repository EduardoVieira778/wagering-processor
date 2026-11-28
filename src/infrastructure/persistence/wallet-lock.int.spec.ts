import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../../db/mikro-orm.config";
import { Money } from "../../domain/money";
import { Wallet } from "../../domain/wallet";
import { InsufficientFundsError } from "../../domain/errors";
import { WalletRepository } from "./repositories";

let orm: MikroORM;
beforeAll(async () => { orm = await MikroORM.init(config); });
afterAll(async () => { await orm.close(); });

const brl = (a: string) => Money.from({ amount: a, currency: "BRL" });

async function createWallet(balance: string): Promise<string> {
  const w = Wallet.open({ id: randomUUID(), playerId: randomUUID(), initialBalance: brl(balance) });
  await orm.em.fork().transactional(async (em) => {
    new WalletRepository(em).insert(w);
  });
  return w.id;
}

/** Uma "tentativa": trava, debita e grava. Devolve "ok" ou "insufficient". */
async function tryDebit(walletId: string, amount: string): Promise<"ok" | "insufficient"> {
  try {
    await orm.em.fork().transactional(async (em) => {
      const repo = new WalletRepository(em);
      const wallet = await repo.findByIdForUpdate(walletId);
      wallet!.debit({
        entryId: randomUUID(),
        transactionId: randomUUID(),
        money: brl(amount),
        at: new Date(),
      });
      await repo.save(wallet!);
    });
    return "ok";
  } catch (e) {
    if (e instanceof InsufficientFundsError) return "insufficient";
    throw e;
  }
}

describe("Lock pessimista da wallet", () => {
  it("duas apostas de 80 em saldo 100: exatamente uma passa", async () => {
    const id = await createWallet("100.00");
    const results = await Promise.all([tryDebit(id, "80.00"), tryDebit(id, "80.00")]);

    expect(results.filter((r) => r === "ok").length).toBe(1);
    expect(results.filter((r) => r === "insufficient").length).toBe(1);

    const final = await new WalletRepository(orm.em.fork()).findById(id);
    expect(final!.balance.toString()).toBe("20.00");
    expect(final!.version).toBe(2);
  });

  it("30 débitos de 10 em saldo 100: exatamente 10 passam, saldo 0", async () => {
    const id = await createWallet("100.00");
    const results = await Promise.all(Array.from({ length: 30 }, () => tryDebit(id, "10.00")));

    expect(results.filter((r) => r === "ok").length).toBe(10);
    const final = await new WalletRepository(orm.em.fork()).findById(id);
    expect(final!.balance.toString()).toBe("0.00");
  });

  it("wallets distintas em paralelo não interferem", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => createWallet("50.00")));
    const results = await Promise.all(ids.map((id) => tryDebit(id, "50.00")));
    expect(results.every((r) => r === "ok")).toBe(true);
  });
});