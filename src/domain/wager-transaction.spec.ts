import { describe, it, expect } from "bun:test";
import {
  WagerTransaction,
  WagerTransactionKind as K,
  WagerTransactionStatus as S,
} from "./wager-transaction";
import { FailureCode } from "./failure-code";
import { LedgerDirection } from "./ledger-entry";
import { InvalidTransactionError, InvalidTransactionStateError } from "./errors";
import { Money } from "./money";

const brl = (amount: string) => Money.from({ amount, currency: "BRL" });

const make = (kind: K, ref?: string, amount = "25") =>
  WagerTransaction.create({
    id: "t1", providerId: "prov", externalTransactionId: "ext1",
    idempotencyKey: "prov:ext1", payloadHash: "h1", walletId: "w1", playerId: "p1",
    roundId: "r1", gameId: "g1", kind, money: brl(amount),
    referenceExternalTransactionId: ref, createdAt: new Date(),
  });

describe("WagerTransaction.create", () => {
  it("nasce em PENDING", () => {
    expect(make(K.Bet).status).toBe(S.Pending);
  });
  it("REFUND e ROLLBACK exigem referência", () => {
    expect(() => make(K.Refund)).toThrow(InvalidTransactionError);
    expect(() => make(K.Rollback)).toThrow(InvalidTransactionError);
  });
  it("BET não aceita referência", () => {
    expect(() => make(K.Bet, "x")).toThrow(InvalidTransactionError);
  });
  it("rejeita valor zero", () => {
    expect(() => make(K.Bet, undefined, "0")).toThrow(InvalidTransactionError);
  });
});

describe("WagerTransaction transições", () => {
  it("PENDING → PROCESSED", () => {
    const t = make(K.Bet);
    const at = new Date();
    t.markProcessed(undefined, at);
    expect(t.status).toBe(S.Processed);
    expect(t.processedAt).toBe(at);
    expect(t.isTerminal()).toBe(true);
  });
  it("PENDING → PENDING_REFERENCE → PROCESSED", () => {
    const t = make(K.Refund, "ext0");
    t.markPendingReference();
    expect(t.status).toBe(S.PendingReference);
    expect(t.isTerminal()).toBe(false);
    t.markProcessed("ref-id", new Date());
    expect(t.referenceTransactionId).toBe("ref-id");
  });
  it("PENDING → REJECTED guarda o failureCode", () => {
    const t = make(K.Bet);
    t.reject(FailureCode.InsufficientFunds);
    expect(t.status).toBe(S.Rejected);
    expect(t.failureCode).toBe(FailureCode.InsufficientFunds);
  });
  it("PENDING → FAILED", () => {
    const t = make(K.Bet);
    t.fail(FailureCode.InternalError);
    expect(t.status).toBe(S.Failed);
  });
  it("PENDING_REFERENCE → REJECTED", () => {
    const t = make(K.Refund, "ext0");
    t.markPendingReference();
    t.reject(FailureCode.ReferenceNotFound);
    expect(t.status).toBe(S.Rejected);
  });
  it("estados terminais não transicionam", () => {
    const t = make(K.Bet);
    t.markProcessed(undefined, new Date());
    expect(() => t.reject(FailureCode.InsufficientFunds)).toThrow(InvalidTransactionStateError);
    expect(() => t.fail(FailureCode.InternalError)).toThrow(InvalidTransactionStateError);
    expect(() => t.markProcessed(undefined, new Date())).toThrow(InvalidTransactionStateError);
  });
  it("só PENDING vai para PENDING_REFERENCE", () => {
    const t = make(K.Refund, "ext0");
    t.markPendingReference();
    expect(() => t.markPendingReference()).toThrow(InvalidTransactionStateError);
  });
});

describe("WagerTransaction consultas", () => {
  it("affectsBalance é falso só para LOSS", () => {
    expect(make(K.Loss).affectsBalance()).toBe(false);
    expect(make(K.Bet).affectsBalance()).toBe(true);
    expect(make(K.Win).affectsBalance()).toBe(true);
  });
  it("requiresReference", () => {
    expect(make(K.Refund, "x").requiresReference()).toBe(true);
    expect(make(K.Rollback, "x").requiresReference()).toBe(true);
    expect(make(K.Bet).requiresReference()).toBe(false);
  });
  it("matchesPayload compara o hash", () => {
    const t = make(K.Bet);
    expect(t.matchesPayload("h1")).toBe(true);
    expect(t.matchesPayload("outro")).toBe(false);
  });
});

describe("WagerTransaction.ledgerDirectionFor", () => {
  it("BET debita; WIN e REFUND creditam", () => {
    expect(make(K.Bet).ledgerDirectionFor()).toBe(LedgerDirection.Debit);
    expect(make(K.Win).ledgerDirectionFor()).toBe(LedgerDirection.Credit);
    expect(make(K.Refund, "x").ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });
  it("ROLLBACK inverte a referência", () => {
    const rb = make(K.Rollback, "x");
    expect(rb.ledgerDirectionFor(make(K.Bet))).toBe(LedgerDirection.Credit);
    expect(rb.ledgerDirectionFor(make(K.Win))).toBe(LedgerDirection.Debit);
  });
  it("ROLLBACK sem referência lança erro", () => {
    expect(() => make(K.Rollback, "x").ledgerDirectionFor()).toThrow(InvalidTransactionError);
  });
  it("LOSS lança erro", () => {
    expect(() => make(K.Loss).ledgerDirectionFor()).toThrow(InvalidTransactionError);
  });
});