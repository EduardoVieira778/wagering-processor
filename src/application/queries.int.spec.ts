import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { randomUUID } from "crypto";
import { MikroORM } from "@mikro-orm/postgresql";
import config from "../db/mikro-orm.config";
import { InvalidInputError, WalletNotFoundError } from "../domain/errors";
import { CreateWalletUseCase } from "./create-wallet";
import { SubmitTransactionUseCase } from "./submit-transaction";
import { QueryService } from "./queries";

let orm: MikroORM;
let create: CreateWalletUseCase;
let submit: SubmitTransactionUseCase;
let queries: QueryService;

beforeAll(async () => {
  orm = await MikroORM.init(config);
  create = new CreateWalletUseCase(orm.em);
  submit = new SubmitTransactionUseCase(orm.em);
  queries = new QueryService(orm.em);
});
afterAll(async () => { await orm.close(); });

describe("QueryService", () => {
  it("pagina o ledger por cursor sem repetir nem perder lançamentos", async () => {
    const w = await create.execute({
      playerId: randomUUID(), initialBalance: { amount: "100.00", currency: "BRL" },
    });
    for (let i = 0; i < 5; i++) {
      const ext = randomUUID();
      await submit.execute({
        idempotencyKey: `prov:${ext}`, providerId: "prov", externalTransactionId: ext,
        playerId: w.playerId, walletId: w.id, roundId: "r1", gameId: "g1", kind: "BET",
        money: { amount: "10.00", currency: "BRL" },
      });
    }

    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await queries.getLedger(w.id, cursor, "2");
      ids.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    expect(ids.length).toBe(6); // 1 OPENING + 5 débitos
    expect(new Set(ids).size).toBe(6);
  });

  it("rejeita cursor e limit inválidos", async () => {
    const w = await create.execute({
      playerId: randomUUID(), initialBalance: { amount: "10.00", currency: "BRL" },
    });
    await expect(queries.getLedger(w.id, "lixo")).rejects.toThrow(InvalidInputError);
    await expect(queries.getLedger(w.id, undefined, "0")).rejects.toThrow(InvalidInputError);
  });

  it("wallet inexistente: 404 de domínio", async () => {
    await expect(queries.getWallet(randomUUID())).rejects.toThrow(WalletNotFoundError);
  });
});