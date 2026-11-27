import { Money } from "./money";
import { FailureCode } from "./failure-code";
import { LedgerDirection } from "./ledger-entry";
import { InvalidTransactionError, InvalidTransactionStateError } from "./errors";

export enum WagerTransactionKind {
    Opening = "OPENING",
    Bet = "BET",
    Win = "WIN",
    Loss = "LOSS",
    Refund = "REFUND",
    Rollback = "ROLLBACK",
}

export enum WagerTransactionStatus {
    Pending = "PENDING",
    PendingReference = "PENDING_REFERENCE",
    Processed = "PROCESSED",
    Rejected = "REJECTED",
    Failed = "FAILED",
}

export interface CreateWagerTransactionProps {
    id: string;
    providerId: string;
    externalTransactionId: string;
    idempotencyKey: string;
    payloadHash: string;
    walletId: string;
    playerId: string;
    roundId: string;
    gameId: string;
    kind: WagerTransactionKind;
    money: Money;
    referenceExternalTransactionId?: string;
    createdAt: Date;
}

export interface WagerTransactionState extends CreateWagerTransactionProps {
    status: WagerTransactionStatus;
    referenceTransactionId?: string;
    failureCode?: FailureCode;
    processedAt?: Date;
}

export class WagerTransaction {
    private constructor(
        public readonly id: string,
        public readonly providerId: string,
        public readonly externalTransactionId: string,
        public readonly idempotencyKey: string,
        public readonly payloadHash: string,
        public readonly walletId: string,
        public readonly playerId: string,
        public readonly roundId: string,
        public readonly gameId: string,
        public readonly kind: WagerTransactionKind,
        public readonly money: Money,
        public readonly referenceExternalTransactionId: string | undefined,
        public readonly createdAt: Date,
        private _status: WagerTransactionStatus,
        private _referenceTransactionId?: string,
        private _failureCode?: FailureCode,
        private _processedAt?: Date,
    ) { }

    /** Nasce em PENDING e valida a exigência de referência por kind. */
    static create(p: CreateWagerTransactionProps): WagerTransaction {
        const needsRef =
            p.kind === WagerTransactionKind.Refund || p.kind === WagerTransactionKind.Rollback;
        if (needsRef && !p.referenceExternalTransactionId) {
            throw new InvalidTransactionError(`${p.kind} exige referenceExternalTransactionId`);
        }
        if (!needsRef && p.referenceExternalTransactionId) {
            throw new InvalidTransactionError(`${p.kind} não aceita referenceExternalTransactionId`);
        }
        if (!p.money.isPositive()) {
            throw new InvalidTransactionError("O valor da transação deve ser positivo");
        }
        return WagerTransaction.build({ ...p, status: WagerTransactionStatus.Pending });
    }

    /** Reconstrói do banco, sem revalidar transições. */
    static rehydrate(s: WagerTransactionState): WagerTransaction {
        return WagerTransaction.build(s);
    }

    get status(): WagerTransactionStatus { return this._status; }
    get referenceTransactionId(): string | undefined { return this._referenceTransactionId; }
    get failureCode(): FailureCode | undefined { return this._failureCode; }
    get processedAt(): Date | undefined { return this._processedAt; }

    // ---- transições
    markProcessed(referenceTransactionId: string | undefined, at: Date): void {
        this.assertNotTerminal("PROCESSED");
        this._status = WagerTransactionStatus.Processed;
        this._referenceTransactionId = referenceTransactionId;
        this._processedAt = at;
    }

    markPendingReference(): void {
        if (this._status !== WagerTransactionStatus.Pending) {
            throw new InvalidTransactionStateError(
                `Só PENDING vai para PENDING_REFERENCE (atual: ${this._status})`,
            );
        }
        this._status = WagerTransactionStatus.PendingReference;
    }

    reject(code: FailureCode): void {
        this.assertNotTerminal("REJECTED");
        this._status = WagerTransactionStatus.Rejected;
        this._failureCode = code;
    }

    fail(code: FailureCode): void {
        this.assertNotTerminal("FAILED");
        this._status = WagerTransactionStatus.Failed;
        this._failureCode = code;
    }

    // ---- consultas
    isTerminal(): boolean {
        return (
            this._status === WagerTransactionStatus.Processed ||
            this._status === WagerTransactionStatus.Rejected ||
            this._status === WagerTransactionStatus.Failed
        );
    }

    affectsBalance(): boolean {
        return this.kind !== WagerTransactionKind.Loss;
    }

    requiresReference(): boolean {
        return this.kind === WagerTransactionKind.Refund || this.kind === WagerTransactionKind.Rollback;
    }

    matchesPayload(payloadHash: string): boolean {
        return this.payloadHash === payloadHash;
    }

    /** Direção do lançamento. ROLLBACK é o inverso da referência. */
    ledgerDirectionFor(reference?: WagerTransaction): LedgerDirection {
        switch (this.kind) {
            case WagerTransactionKind.Bet:
                return LedgerDirection.Debit;
            case WagerTransactionKind.Win:
            case WagerTransactionKind.Refund:
            case WagerTransactionKind.Opening:
                return LedgerDirection.Credit;
            case WagerTransactionKind.Rollback: {
                if (!reference) {
                    throw new InvalidTransactionError("ROLLBACK precisa da transação de referência");
                }
                return reference.ledgerDirectionFor() === LedgerDirection.Debit
                    ? LedgerDirection.Credit
                    : LedgerDirection.Debit;
            }
            case WagerTransactionKind.Loss:
                throw new InvalidTransactionError("LOSS não gera lançamento");
        }
    }

    private assertNotTerminal(target: string): void {
        if (this.isTerminal()) {
            throw new InvalidTransactionStateError(
                `Transação já terminal (${this._status}); não pode ir para ${target}`,
            );
        }
    }

    private static build(s: WagerTransactionState): WagerTransaction {
        return new WagerTransaction(
            s.id, s.providerId, s.externalTransactionId, s.idempotencyKey, s.payloadHash,
            s.walletId, s.playerId, s.roundId, s.gameId, s.kind, s.money,
            s.referenceExternalTransactionId, s.createdAt,
            s.status, s.referenceTransactionId, s.failureCode, s.processedAt,
        );
    }
}