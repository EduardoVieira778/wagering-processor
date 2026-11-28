import { EntitySchema } from "@mikro-orm/core";

export class WalletRow {
  id!: string;
  playerId!: string;
  currency!: string;
  balance!: string;
  version!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export class WagerTransactionRow {
  id!: string;
  providerId!: string;
  externalTransactionId!: string;
  idempotencyKey!: string;
  payloadHash!: string;
  walletId!: string;
  playerId!: string;
  roundId!: string;
  gameId!: string;
  kind!: string;
  amount!: string;
  currency!: string;
  referenceExternalTransactionId!: string | null;
  referenceTransactionId!: string | null;
  status!: string;
  failureCode!: string | null;
  createdAt!: Date;
  processedAt!: Date | null;
  referenceAttempts!: number;
  nextReferenceAttemptAt!: Date | null;
  resultingBalance!: string | null;
}

export class LedgerEntryRow {
  id!: string;
  walletId!: string;
  transactionId!: string;
  direction!: string;
  amount!: string;
  currency!: string;
  balanceBefore!: string;
  balanceAfter!: string;
  createdAt!: Date;
}

export class InboxMessageRow {
  consumerName!: string;
  messageId!: string;
  payloadHash!: string;
  receivedAt!: Date;
  processedAt!: Date | null;
}

export class OutboxMessageRow {
  id!: string;
  aggregateId!: string;
  eventType!: string;
  payload!: Record<string, unknown>;
  occurredAt!: Date;
  attempts!: number;
  nextAttemptAt!: Date | null;
  publishedAt!: Date | null;
}

const money = { type: "string", columnType: "numeric(19,2)" } as const;
const ts = { type: "Date", columnType: "timestamptz" } as const;
const tsNull = { ...ts, nullable: true } as const;
const text = { type: "string" } as const;
const textNull = { type: "string", nullable: true } as const;

export const WalletSchema = new EntitySchema<WalletRow>({
  class: WalletRow,
  tableName: "wallets",
  properties: {
    id: { type: "uuid", primary: true },
    playerId: { type: "uuid" },
    currency: { type: "string", columnType: "char(3)" },
    balance: money,
    version: { type: "number", columnType: "integer" },
    createdAt: ts,
    updatedAt: ts,
  },
});

export const WagerTransactionSchema = new EntitySchema<WagerTransactionRow>({
  class: WagerTransactionRow,
  tableName: "wager_transactions",
  properties: {
    id: { type: "uuid", primary: true },
    providerId: text,
    externalTransactionId: text,
    idempotencyKey: text,
    payloadHash: text,
    walletId: { type: "uuid" },
    playerId: { type: "uuid" },
    roundId: text,
    gameId: text,
    kind: text,
    amount: money,
    currency: { type: "string", columnType: "char(3)" },
    referenceExternalTransactionId: textNull,
    referenceTransactionId: { type: "uuid", nullable: true },
    status: text,
    failureCode: textNull,
    createdAt: ts,
    processedAt: tsNull,
    referenceAttempts: { type: "number", columnType: "integer" },
    nextReferenceAttemptAt: tsNull,
    resultingBalance: { type: "string", columnType: "numeric(19,2)", nullable: true },
  },
});

export const LedgerEntrySchema = new EntitySchema<LedgerEntryRow>({
  class: LedgerEntryRow,
  tableName: "wallet_ledger_entries",
  properties: {
    id: { type: "uuid", primary: true },
    walletId: { type: "uuid" },
    transactionId: { type: "uuid" },
    direction: text,
    amount: money,
    currency: { type: "string", columnType: "char(3)" },
    balanceBefore: money,
    balanceAfter: money,
    createdAt: ts,
  },
});

export const InboxMessageSchema = new EntitySchema<InboxMessageRow>({
  class: InboxMessageRow,
  tableName: "inbox_messages",
  properties: {
    consumerName: { ...text, primary: true },
    messageId: { ...text, primary: true },
    payloadHash: text,
    receivedAt: ts,
    processedAt: tsNull,
  },
});

export const OutboxMessageSchema = new EntitySchema<OutboxMessageRow>({
  class: OutboxMessageRow,
  tableName: "outbox_messages",
  properties: {
    id: { type: "uuid", primary: true },
    aggregateId: text,
    eventType: text,
    payload: { type: "json", columnType: "jsonb" },
    occurredAt: ts,
    attempts: { type: "number", columnType: "integer" },
    nextAttemptAt: tsNull,
    publishedAt: tsNull,
  },
});

export const allSchemas = [
  WalletSchema,
  WagerTransactionSchema,
  LedgerEntrySchema,
  InboxMessageSchema,
  OutboxMessageSchema,
];