import { Money } from "./money";
import { WalletLedgerEntry, LedgerDirection } from "./ledger-entry";
import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletOperationError,
} from "./errors";

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MovementProps {
  entryId: string;
  transactionId: string;
  money: Money;
  at: Date;
}

export class Wallet {
  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    public readonly createdAt: Date,
    private _updatedAt: Date,
  ) {}

  static open(props: { id: string; playerId: string; initialBalance: Money; now?: Date }): Wallet {
    if (props.initialBalance.isNegative()) {
      throw new InvalidWalletOperationError("O saldo inicial não pode ser negativo");
    }
    const now = props.now ?? new Date();
    return new Wallet(
      props.id, props.playerId, props.initialBalance.currency,
      props.initialBalance, 1, now, now,
    );
  }

  /** Reconstrói a partir do banco, sem revalidar. */
  static rehydrate(s: WalletState): Wallet {
    return new Wallet(s.id, s.playerId, s.currency, s.balance, s.version, s.createdAt, s.updatedAt);
  }

  get balance(): Money { return this._balance; }
  get version(): number { return this._version; }
  get updatedAt(): Date { return this._updatedAt; }

  debit(p: MovementProps): WalletLedgerEntry {
    this.assertMovement(p.money);
    if (this._balance.isLessThan(p.money)) {
      throw new InsufficientFundsError("Saldo insuficiente");
    }
    return this.apply(LedgerDirection.Debit, this._balance.subtract(p.money), p);
  }

  credit(p: MovementProps): WalletLedgerEntry {
    this.assertMovement(p.money);
    return this.apply(LedgerDirection.Credit, this._balance.add(p.money), p);
  }

  private apply(direction: LedgerDirection, after: Money, p: MovementProps): WalletLedgerEntry {
    const entry = WalletLedgerEntry.create({
      id: p.entryId,
      walletId: this.id,
      transactionId: p.transactionId,
      direction,
      money: p.money,
      balanceBefore: this._balance,
      balanceAfter: after,
      createdAt: p.at,
    });
    this._balance = after;
    this._version += 1;
    this._updatedAt = p.at;
    return entry;
  }

  private assertMovement(money: Money): void {
    this.assertSameCurrency(money);
    if (!money.isPositive()) {
      throw new InvalidWalletOperationError("O valor da movimentação deve ser positivo");
    }
  }

  private assertSameCurrency(money: Money): void {
    if (money.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}