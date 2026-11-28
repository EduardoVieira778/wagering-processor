import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../../db/mikro-orm.config";
import { Money } from "../../domain/money";
import { Wallet } from "../../domain/wallet";
import { WalletRow } from "./schemas";
import { walletToDomain, walletToRowData } from "./mappers";

let orm: MikroORM;

beforeAll(async () => {
  orm = await MikroORM.init(config);
});
afterAll(async () => {
  await orm.close();
});

const newWallet = () =>
  Wallet.open({
    id: randomUUID(),
    playerId: randomUUID(),
    initialBalance: Money.from({ amount: "100.00", currency: "BRL" }),
  });

describe("Persistência da Wallet", () => {
  it("grava e reidrata sem perder saldo, moeda ou version", async () => {
    const wallet = newWallet();

    const em1 = orm.em.fork();
    em1.create(WalletRow, walletToRowData(wallet));
    await em1.flush();

    const em2 = orm.em.fork(); // fork novo = sem cache, lê do banco de verdade
    const row = await em2.findOneOrFail(WalletRow, { id: wallet.id });
    const back = walletToDomain(row);

    expect(back.balance.toString()).toBe("100.00");
    expect(back.currency).toBe("BRL");
    expect(back.version).toBe(1);
  });

  it("o banco recusa saldo negativo (CHECK)", async () => {
    const em = orm.em.fork();
    em.create(WalletRow, { ...walletToRowData(newWallet()), balance: "-1.00" });
    expect(em.flush()).rejects.toThrow();
  });

  it("o banco recusa segunda wallet do mesmo player e moeda (UNIQUE)", async () => {
    const w = newWallet();
    const em1 = orm.em.fork();
    em1.create(WalletRow, walletToRowData(w));
    await em1.flush();

    const em2 = orm.em.fork();
    em2.create(WalletRow, { ...walletToRowData(w), id: randomUUID() });
    expect(em2.flush()).rejects.toThrow();
  });
});