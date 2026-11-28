export abstract class DomainError extends Error {
    constructor(message: string) {
        super(message);
        this.name = new.target.name;
    }
}

export class CurrencyMismatchError extends DomainError {
    constructor(left: string, right: string) {
        super(`Moedas diferentes: ${left} e ${right}`)
    }
}

export class InvalidMoneyError extends DomainError {}
export class InvalidLedgerEntryError extends DomainError {}
export class InsufficientFundsError extends DomainError {}
export class InvalidWalletOperationError extends DomainError {}
export class InvalidTransactionStateError extends DomainError {}
export class InvalidTransactionError extends DomainError {}
export class IdempotencyConflictError extends DomainError {}
export class WalletNotFoundError extends DomainError {}
export class UnsupportedKindError extends DomainError {}
export class InvalidInputError extends DomainError {}
export class WalletAlreadyExistsError extends DomainError {}
export class TransactionNotFoundError extends DomainError {}