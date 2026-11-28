import { LedgerDirection } from "./ledger-entry";
import { MoneyProps } from "./money";
import { FailureCode } from "./failure-code";

export interface IntegrationEventProps<T> {
  eventId: string;
  aggregateId: string;
  correlationId: string;
  causationId?: string;
  occurredAt: Date;
  data: T;
}

export abstract class IntegrationEvent<T> {
  abstract readonly eventType: string;
  abstract readonly version: number;

  readonly eventId: string;
  readonly aggregateId: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly occurredAt: Date;
  readonly data: Readonly<T>;

  protected constructor(p: IntegrationEventProps<T>) {
    this.eventId = p.eventId;
    this.aggregateId = p.aggregateId;
    this.correlationId = p.correlationId;
    this.causationId = p.causationId;
    this.occurredAt = p.occurredAt;
    this.data = p.data;
  }

  toJSON() {
    return {
      eventId: this.eventId,
      eventType: this.eventType,
      aggregateId: this.aggregateId,
      correlationId: this.correlationId,
      causationId: this.causationId,
      occurredAt: this.occurredAt.toISOString(),
      version: this.version,
      data: this.data,
    };
  }
}

export type EventContext = Omit<IntegrationEventProps<never>, "data" | "aggregateId">;

// ---- dados de cada evento (Money sempre como MoneyProps, nunca a instância)
export interface WagerTransactionProcessedData {
  transactionId: string; walletId: string; providerId: string;
  externalTransactionId: string; kind: string; money: MoneyProps;
}
export interface WagerTransactionRejectedData {
  transactionId: string; walletId: string; providerId: string;
  externalTransactionId: string; kind: string; failureCode: FailureCode;
}
export interface WalletBalanceChangedData {
  walletId: string; transactionId: string; direction: LedgerDirection;
  money: MoneyProps; balanceBefore: MoneyProps; balanceAfter: MoneyProps; walletVersion: number;
}
export interface WagerTransactionPendingReferenceData {
  transactionId: string; walletId: string; providerId: string;
  externalTransactionId: string; referenceExternalTransactionId: string;
}

export class WagerTransactionProcessed extends IntegrationEvent<WagerTransactionProcessedData> {
  readonly eventType = "WagerTransactionProcessed";
  readonly version = 1;
  static from(aggregateId: string, data: WagerTransactionProcessedData, ctx: EventContext) {
    return new WagerTransactionProcessed({ ...ctx, aggregateId, data });
  }
}
export class WagerTransactionRejected extends IntegrationEvent<WagerTransactionRejectedData> {
  readonly eventType = "WagerTransactionRejected";
  readonly version = 1;
  static from(aggregateId: string, data: WagerTransactionRejectedData, ctx: EventContext) {
    return new WagerTransactionRejected({ ...ctx, aggregateId, data });
  }
}
export class WalletBalanceChanged extends IntegrationEvent<WalletBalanceChangedData> {
  readonly eventType = "WalletBalanceChanged";
  readonly version = 1;
  static from(aggregateId: string, data: WalletBalanceChangedData, ctx: EventContext) {
    return new WalletBalanceChanged({ ...ctx, aggregateId, data });
  }
}
export class WagerTransactionPendingReference extends IntegrationEvent<WagerTransactionPendingReferenceData> {
  readonly eventType = "WagerTransactionPendingReference";
  readonly version = 1;
  static from(aggregateId: string, data: WagerTransactionPendingReferenceData, ctx: EventContext) {
    return new WagerTransactionPendingReference({ ...ctx, aggregateId, data });
  }
}