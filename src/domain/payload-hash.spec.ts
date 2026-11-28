import { describe, it, expect } from "bun:test";
import { canonicalJson, computePayloadHash, PayloadFields } from "./payload-hash";
import { OutboxMessage } from "./outbox-message";
import { WalletBalanceChanged } from "./events";
import { LedgerDirection } from "./ledger-entry";

const base: PayloadFields = {
  providerId: "p", externalTransactionId: "e1", playerId: "pl", walletId: "w",
  roundId: "r", gameId: "g", kind: "BET", money: { amount: "25.00", currency: "BRL" },
};

describe("payload hash", () => {
  it("canonicalJson ignora a ordem das chaves", () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe(canonicalJson({ a: { c: 2, d: 1 }, b: 1 }));
  });
  it("mesmo payload gera o mesmo hash", () => {
    expect(computePayloadHash(base)).toBe(computePayloadHash({ ...base }));
  });
  it("25 e 25.00 geram o mesmo hash", () => {
    expect(computePayloadHash({ ...base, money: { amount: "25", currency: "BRL" } }))
      .toBe(computePayloadHash(base));
  });
  it("valor diferente gera hash diferente", () => {
    expect(computePayloadHash({ ...base, money: { amount: "26.00", currency: "BRL" } }))
      .not.toBe(computePayloadHash(base));
  });
});

describe("OutboxMessage", () => {
  const ev = WalletBalanceChanged.from("w1", {
    walletId: "w1", transactionId: "t1", direction: LedgerDirection.Debit,
    money: { amount: "10.00", currency: "BRL" },
    balanceBefore: { amount: "100.00", currency: "BRL" },
    balanceAfter: { amount: "90.00", currency: "BRL" }, walletVersion: 2,
  }, { eventId: "ev1", correlationId: "c1", occurredAt: new Date() });

  it("nasce pendente e vencida", () => {
    const m = OutboxMessage.enqueue(ev);
    expect(m.isPending()).toBe(true);
    expect(m.isDue(new Date())).toBe(true);
    expect(m.eventType).toBe("WalletBalanceChanged");
  });
  it("scheduleRetry aplica backoff exponencial", () => {
    const m = OutboxMessage.enqueue(ev);
    const now = new Date("2026-01-01T00:00:00Z");
    m.scheduleRetry(now);
    expect(m.attempts).toBe(1);
    expect(m.nextAttemptAt!.getTime() - now.getTime()).toBe(1000);
    m.scheduleRetry(now);
    expect(m.nextAttemptAt!.getTime() - now.getTime()).toBe(2000);
    expect(m.isDue(now)).toBe(false);
  });
  it("markPublished tira da fila", () => {
    const m = OutboxMessage.enqueue(ev);
    m.markPublished(new Date());
    expect(m.isPending()).toBe(false);
    expect(m.isDue(new Date())).toBe(false);
  });
});