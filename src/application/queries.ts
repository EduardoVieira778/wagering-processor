import { EntityManager } from "@mikro-orm/postgresql";
import { MoneyProps } from "../domain/money";
import { InvalidInputError, TransactionNotFoundError, WalletNotFoundError } from "../domain/errors";
import { WalletRepository, WagerTransactionRepository } from "../infrastructure/persistence/repositories";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface LedgerRow {
  id: string; transaction_id: string; direction: string; amount: string; currency: string;
  balance_before: string; balance_after: string; created_at: Date | string;
}

export interface LedgerPage {
  items: {
    id: string; transactionId: string; direction: string; money: MoneyProps;
    balanceBefore: MoneyProps; balanceAfter: MoneyProps; createdAt: string;
  }[];
  nextCursor: string | null;
}

const encodeCursor = (createdAt: Date, id: string) =>
  Buffer.from(JSON.stringify({ t: createdAt.toISOString(), i: id })).toString("base64url");

function decodeCursor(cursor: string): { t: string; i: string } {
  try {
    const c = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof c.t === "string" && !Number.isNaN(Date.parse(c.t)) &&
        typeof c.i === "string" && UUID.test(c.i)) return c;
  } catch { /* cai no erro abaixo */ }
  throw new InvalidInputError("cursor inválido");
}

export class QueryService {
  constructor(private readonly em: EntityManager) {}

  async getWallet(id: string) {
    const w = await new WalletRepository(this.em.fork()).findById(id);
    if (!w) throw new WalletNotFoundError(`Wallet ${id} não encontrada`);
    return {
      id: w.id, playerId: w.playerId, balance: w.balance.toJSON(), version: w.version,
      createdAt: w.createdAt.toISOString(), updatedAt: w.updatedAt.toISOString(),
    };
  }

  async getLedger(walletId: string, cursor?: string, rawLimit?: string): Promise<LedgerPage> {
    let limit = DEFAULT_LIMIT;
    if (rawLimit !== undefined) {
      limit = Number(rawLimit);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new InvalidInputError(`limit deve ser inteiro entre 1 e ${MAX_LIMIT}`);
      }
    }
    await this.getWallet(walletId); // 404 se não existir

    const params: unknown[] = [walletId];
    let where = "wallet_id = ?";
    if (cursor) {
      const c = decodeCursor(cursor);
      where += " AND (created_at, id) > (?::timestamptz, ?::uuid)";
      params.push(c.t, c.i);
    }
    params.push(limit + 1); // um a mais para saber se há próxima página

    const rows = await this.em.fork().getConnection().execute<LedgerRow[]>(
      `SELECT id, transaction_id, direction, amount, currency, balance_before, balance_after, created_at
         FROM wallet_ledger_entries WHERE ${where} ORDER BY created_at, id LIMIT ?`,
      params,
    );

    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id, transactionId: r.transaction_id, direction: r.direction,
        money: { amount: r.amount, currency: r.currency },
        balanceBefore: { amount: r.balance_before, currency: r.currency },
        balanceAfter: { amount: r.balance_after, currency: r.currency },
        createdAt: new Date(r.created_at).toISOString(),
      })),
      nextCursor: rows.length > limit && last ? encodeCursor(new Date(last.created_at), last.id) : null,
    };
  }

  async getTransactionById(id: string) {
    const em = this.em.fork();
    const repo = new WagerTransactionRepository(em);
    return this.toView(repo, await repo.findById(id), id);
  }

  async getTransactionByProvider(providerId: string, externalId: string) {
    const em = this.em.fork();
    const repo = new WagerTransactionRepository(em);
    return this.toView(repo, await repo.findByProviderExternalId(providerId, externalId), externalId);
  }

  private async toView(
    repo: WagerTransactionRepository,
    t: Awaited<ReturnType<WagerTransactionRepository["findById"]>>,
    ref: string,
  ) {
    if (!t) throw new TransactionNotFoundError(`Transação ${ref} não encontrada`);
    const balance = await repo.findResultingBalance(t.id);
    return {
      transactionId: t.id, providerId: t.providerId, externalTransactionId: t.externalTransactionId,
      walletId: t.walletId, playerId: t.playerId, roundId: t.roundId, gameId: t.gameId,
      kind: t.kind, money: t.money.toJSON(), status: t.status, failureCode: t.failureCode,
      referenceExternalTransactionId: t.referenceExternalTransactionId,
      referenceTransactionId: t.referenceTransactionId,
      balance: balance?.toJSON(),
      createdAt: t.createdAt.toISOString(), processedAt: t.processedAt?.toISOString(),
    };
  }
}