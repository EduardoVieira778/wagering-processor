import { describe, it, expect } from "bun:test";
import { WalletLedgerEntry, LedgerDirection } from "./ledger-entry";
import { InvalidLedgerEntryError, CurrencyMismatchError } from "./errors";
import { Money } from "./money";

const brl = (amount: string) => Money.from({ amount, currency: "BRL" });
const usd = (amount: string) => Money.from({ amount, currency: "USD" });

const base = {
    id: "e1",
    walletId: "w1",
    transactionId: "t1",
    createdAt: new Date(),
};

describe("WalletLedgerEntry.create", () => {
    it("aceita um débito consistente", () => {
        const e = WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Debit,
            money: brl("30"), balanceBefore: brl("100"), balanceAfter: brl("70"),
        });
        expect(e.isBalanced()).toBe(true);
    });

    it("aceita um crédito consistente", () => {
        const e = WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Credit,
            money: brl("30"), balanceBefore: brl("100"), balanceAfter: brl("130"),
        });
        expect(e.isBalanced()).toBe(true);
    });

    it("rejeita aritmética inconsistente", () => {
        expect(() => WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Debit,
            money: brl("30"), balanceBefore: brl("100"), balanceAfter: brl("60"),
        })).toThrow(InvalidLedgerEntryError);
    });

    it("rejeita valor zero", () => {
        expect(() => WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Credit,
            money: brl("0"), balanceBefore: brl("100"), balanceAfter: brl("100"),
        })).toThrow(InvalidLedgerEntryError);
    });

    it("rejeita saldo final negativo", () => {
        expect(() => WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Debit,
            money: brl("150"),
            balanceBefore: brl("100"),
            balanceAfter: brl("50").negate(),
        })).toThrow(InvalidLedgerEntryError);
    });

    it("rejeita moedas diferentes", () => {
        expect(() => WalletLedgerEntry.create({
            ...base, direction: LedgerDirection.Debit,
            money: usd("30"), balanceBefore: brl("100"), balanceAfter: brl("70"),
        })).toThrow(CurrencyMismatchError);
    });
});

describe("WalletLedgerEntry.rehydrate", () => {
    it("não revalida (reconstrói estado já persistido)", () => {
        const e = WalletLedgerEntry.rehydrate({
            ...base, direction: LedgerDirection.Debit,
            money: brl("30"), balanceBefore: brl("100"), balanceAfter: brl("60"),
        });
        expect(e.isBalanced()).toBe(false);
    });
});