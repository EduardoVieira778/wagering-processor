import { describe, it, expect } from "bun:test";
import { Wallet } from "./wallet";
import { Money } from "./money";
import { LedgerDirection } from "./ledger-entry";
import {
  CurrencyMismatchError,
  InsufficientFundsError,
  InvalidWalletOperationError,
} from "./errors";

const brl = (amount: string) => Money.from({ amount, currency: "BRL" });
const usd = (amount: string) => Money.from({ amount, currency: "USD" });

const newWallet = (initial = "100") =>
  Wallet.open({ id: "w1", playerId: "p1", initialBalance: brl(initial) });

const mv = (money: Money) => ({ entryId: "e1", transactionId: "t1", money, at: new Date() });

describe("Wallet.open", () => {
  it("abre com saldo inicial e version 1", () => {
    const w = newWallet("100");
    expect(w.balance.toString()).toBe("100.00");
    expect(w.version).toBe(1);
    expect(w.currency).toBe("BRL");
  });
});

describe("Wallet.debit", () => {
  it("debita, gera lançamento e incrementa a version", () => {
    const w = newWallet("100");
    const entry = w.debit(mv(brl("30")));
    expect(w.balance.toString()).toBe("70.00");
    expect(w.version).toBe(2);
    expect(entry.direction).toBe(LedgerDirection.Debit);
    expect(entry.balanceBefore.toString()).toBe("100.00");
    expect(entry.balanceAfter.toString()).toBe("70.00");
  });

  it("aceita debitar exatamente o saldo", () => {
    const w = newWallet("100");
    w.debit(mv(brl("100")));
    expect(w.balance.toString()).toBe("0.00");
  });

  it("rejeita saldo insuficiente sem alterar nada", () => {
    const w = newWallet("100");
    expect(() => w.debit(mv(brl("100.01")))).toThrow(InsufficientFundsError);
    expect(w.balance.toString()).toBe("100.00");
    expect(w.version).toBe(1);
  });

  it("rejeita valor zero", () => {
    expect(() => newWallet().debit(mv(brl("0")))).toThrow(InvalidWalletOperationError);
  });

  it("rejeita moeda diferente", () => {
    expect(() => newWallet().debit(mv(usd("10")))).toThrow(CurrencyMismatchError);
  });
});

describe("Wallet.credit", () => {
  it("credita, gera lançamento e incrementa a version", () => {
    const w = newWallet("100");
    const entry = w.credit(mv(brl("25.50")));
    expect(w.balance.toString()).toBe("125.50");
    expect(w.version).toBe(2);
    expect(entry.direction).toBe(LedgerDirection.Credit);
    expect(entry.isBalanced()).toBe(true);
  });

  it("rejeita moeda diferente", () => {
    expect(() => newWallet().credit(mv(usd("10")))).toThrow(CurrencyMismatchError);
  });
});

describe("Wallet saldo vs ledger", () => {
  it("o saldo final é igual ao reconstruído pelos lançamentos", () => {
    const w = newWallet("100");
    const entries = [w.debit(mv(brl("30"))), w.credit(mv(brl("10"))), w.debit(mv(brl("5")))];
    const last = entries[entries.length - 1]!;
    expect(w.balance.equals(last.balanceAfter)).toBe(true);
  });
});