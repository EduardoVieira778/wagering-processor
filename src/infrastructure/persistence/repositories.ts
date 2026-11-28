import { EntityManager, LockMode } from "@mikro-orm/postgresql";
import { Wallet } from "../../domain/wallet";
import { WalletLedgerEntry } from "../../domain/ledger-entry";
import { WagerTransaction } from "../../domain/wager-transaction";
import {
  WalletRow,
  WagerTransactionRow,
  LedgerEntryRow,
  OutboxMessageRow
} from "./schemas";
import {
  walletToDomain,
  walletToRowData,
  transactionToDomain,
  transactionToRowData,
  ledgerEntryToRowData,
} from "./mappers";
import { OutboxMessage } from "../../domain/outbox-message";
import { Money } from "../../domain/money";
import { InboxMessage, InboxRef } from "../../domain/inbox-message";

export class WalletRepository {
  constructor(private readonly em: EntityManager) { }

  /** Busca a wallet SEM travar (consultas). */
  async findById(id: string): Promise<Wallet | null> {
    const row = await this.em.findOne(WalletRow, { id });
    return row ? walletToDomain(row) : null;
  }

  /** Busca e TRAVA a linha (SELECT ... FOR UPDATE). Só dentro de transação. */
  async findByIdForUpdate(id: string): Promise<Wallet | null> {
    const row = await this.em.findOne(WalletRow, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
    return row ? walletToDomain(row) : null;
  }

  /** Cria a linha de uma wallet nova. */
  insert(wallet: Wallet): void {
    this.em.create(WalletRow, walletToRowData(wallet));
  }

  /** Grava saldo/version/updatedAt de uma wallet já travada. */
  async save(wallet: Wallet): Promise<void> {
    const row = await this.em.findOneOrFail(WalletRow, { id: wallet.id });
    row.balance = wallet.balance.toString();
    row.version = wallet.version;
    row.updatedAt = wallet.updatedAt;
  }
}

export class WagerTransactionRepository {
  constructor(private readonly em: EntityManager) { }

  async findByIdempotencyKey(key: string): Promise<WagerTransaction | null> {
    const row = await this.em.findOne(WagerTransactionRow, { idempotencyKey: key });
    return row ? transactionToDomain(row) : null;
  }

  async findByProviderExternalId(providerId: string, externalId: string): Promise<WagerTransaction | null> {
    const row = await this.em.findOne(WagerTransactionRow, {
      providerId,
      externalTransactionId: externalId,
    });
    return row ? transactionToDomain(row) : null;
  }

  async findById(id: string): Promise<WagerTransaction | null> {
    const row = await this.em.findOne(WagerTransactionRow, { id });
    return row ? transactionToDomain(row) : null;
  }

  insert(tx: WagerTransaction): void {
    this.em.create(WagerTransactionRow, {
      ...transactionToRowData(tx),
      referenceAttempts: 0,
      nextReferenceAttemptAt: null,
      resultingBalance: null,
    });
  }

  /** Atualiza os campos que mudam nas transições de estado. */
  async save(tx: WagerTransaction): Promise<void> {
    const row = await this.em.findOneOrFail(WagerTransactionRow, { id: tx.id });
    row.status = tx.status;
    row.failureCode = tx.failureCode ?? null;
    row.referenceTransactionId = tx.referenceTransactionId ?? null;
    row.processedAt = tx.processedAt ?? null;
  }

  async setResultingBalance(id: string, balance: Money): Promise<void> {
    const row = await this.em.findOneOrFail(WagerTransactionRow, { id });
    row.resultingBalance = balance.toString();
  }

  async findResultingBalance(id: string): Promise<Money | null> {
    const row = await this.em.findOne(WagerTransactionRow, { id });
    return row?.resultingBalance
      ? Money.from({ amount: row.resultingBalance, currency: row.currency })
      : null;
  }

  /** Alguma transação PROCESSED já reverteu esta referência? */
  async findReversal(referenceId: string): Promise<WagerTransaction | null> {
    const row = await this.em.findOne(WagerTransactionRow, {
      referenceTransactionId: referenceId,
      status: "PROCESSED",
    });
    return row ? transactionToDomain(row) : null;
  }

  /** Agenda a próxima tentativa do worker de referências pendentes. */
  async scheduleReferenceAttempt(id: string, attempts: number, nextAt: Date): Promise<void> {
    const row = await this.em.findOneOrFail(WagerTransactionRow, { id });
    row.referenceAttempts = attempts;
    row.nextReferenceAttemptAt = nextAt;
  }

    async getReferenceAttempts(id: string): Promise<number> {
    const row = await this.em.findOneOrFail(WagerTransactionRow, { id });
    return row.referenceAttempts;
  }

  /** IDs de PENDING_REFERENCE com próxima tentativa vencida (sem travar). */
  async findDuePendingReference(limit: number): Promise<string[]> {
    const rows = await this.em.execute<{ id: string }[]>(
      `SELECT id FROM wager_transactions
        WHERE status = 'PENDING_REFERENCE' AND next_reference_attempt_at <= now()
        ORDER BY next_reference_attempt_at LIMIT ?`,
      [limit],
    );
    return rows.map((r) => r.id);
  }
}

export class LedgerRepository {
  constructor(private readonly em: EntityManager) { }

  insert(entry: WalletLedgerEntry): void {
    this.em.create(LedgerEntryRow, ledgerEntryToRowData(entry));
  }

  /** Soma do ledger: créditos - débitos. Usada na reconciliação e nos testes. */
  async sumForWallet(walletId: string): Promise<string> {
    const res = await this.em.getConnection().execute<{ total: string }[]>(
      `SELECT COALESCE(SUM(CASE direction WHEN 'CREDIT' THEN amount ELSE -amount END), 0)::text AS total
         FROM wallet_ledger_entries WHERE wallet_id = ?`,
      [walletId],
    );
    return res[0]!.total;
  }
}

export class OutboxRepository {
  constructor(private readonly em: EntityManager) { }

  insert(msg: OutboxMessage): void {
    this.em.create(OutboxMessageRow, {
      id: msg.id,
      aggregateId: msg.aggregateId,
      eventType: msg.eventType,
      payload: msg.payload as Record<string, unknown>,
      occurredAt: msg.occurredAt,
      attempts: msg.attempts,
      nextAttemptAt: msg.nextAttemptAt ?? null,
      publishedAt: msg.publishedAt ?? null,
    });
  }
}

export class InboxRepository {
  constructor(private readonly em: EntityManager) {}

  async find(consumerName: string, messageId: string): Promise<InboxMessage | null> {
    const rows = await this.em.execute<{
      consumer_name: string; message_id: string; payload_hash: string;
      received_at: Date; processed_at: Date | null;
    }[]>(
      `SELECT consumer_name, message_id, payload_hash, received_at, processed_at
         FROM inbox_messages WHERE consumer_name = ? AND message_id = ?`,
      [consumerName, messageId],
    );
    const r = rows[0];
    if (!r) return null;
    return InboxMessage.rehydrate({
      messageId: r.message_id, consumerName: r.consumer_name, payloadHash: r.payload_hash,
      receivedAt: new Date(r.received_at),
      processedAt: r.processed_at ? new Date(r.processed_at) : undefined,
    });
  }

  /** Registra a mensagem como processada. Idempotente (PK composta). */
  async markProcessed(ref: InboxRef, at: Date): Promise<void> {
    await this.em.execute(
      `INSERT INTO inbox_messages (consumer_name, message_id, payload_hash, received_at, processed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (consumer_name, message_id) DO NOTHING`,
      [ref.consumerName, ref.messageId, ref.payloadHash, at, at],
    );
  }
}