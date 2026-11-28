import { randomUUID } from "crypto";
import { EntityManager, UniqueConstraintViolationException } from "@mikro-orm/postgresql";
import { Money, MoneyProps } from "../domain/money";
import { Wallet } from "../domain/wallet";
import { WagerTransaction, WagerTransactionKind, WagerTransactionStatus } from "../domain/wager-transaction";
import { FailureCode } from "../domain/failure-code";
import { computePayloadHash } from "../domain/payload-hash";
import { OutboxMessage } from "../domain/outbox-message";
import { LedgerDirection } from "../domain/ledger-entry";
import {
    WagerTransactionProcessed, WagerTransactionRejected, WalletBalanceChanged,
    WagerTransactionPendingReference, IntegrationEvent,
} from "../domain/events";
import {
    IdempotencyConflictError, InsufficientFundsError, UnsupportedKindError, WalletNotFoundError,
} from "../domain/errors";
import {
    WalletRepository, WagerTransactionRepository, LedgerRepository, OutboxRepository, InboxRepository
} from "../infrastructure/persistence/repositories";
import { InboxRef } from "../domain/inbox-message";
import { metrics, M } from "../observability/metrics";
import { logEvent } from "../observability/logger";

type ReferenceCheck =
    | { type: "ok"; reference: WagerTransaction }
    | { type: "pending" }
    | { type: "reject"; code: FailureCode };

export interface SubmitTransactionInput {
    idempotencyKey: string;
    providerId: string;
    externalTransactionId: string;
    playerId: string;
    walletId: string;
    roundId: string;
    gameId: string;
    kind: string;
    money: MoneyProps;
    referenceExternalTransactionId?: string;
    correlationId?: string;
}

export interface SubmitTransactionResult {
    transactionId: string;
    status: WagerTransactionStatus;
    failureCode?: FailureCode;
    balance: MoneyProps;
    idempotentReplay: boolean;
}

export class SubmitTransactionUseCase {
    constructor(private readonly em: EntityManager) { }

    async execute(input: SubmitTransactionInput, inbox?: InboxRef): Promise<SubmitTransactionResult> {
        // Validação de entrada (erros de DomainError => 400 na API)
        const kind = this.parseKind(input.kind);
        const money = Money.from(input.money);
        const payloadHash = computePayloadHash({
            providerId: input.providerId,
            externalTransactionId: input.externalTransactionId,
            playerId: input.playerId,
            walletId: input.walletId,
            roundId: input.roundId,
            gameId: input.gameId,
            kind,
            money: money.toJSON(),
            referenceExternalTransactionId: input.referenceExternalTransactionId,
        });

        // 1) caminho rápido: já existe?
        const existing = await this.findExisting(input, payloadHash);
        if (existing) { metrics.inc(M.duplicates); return existing; }

        // 2) tenta processar; se perder a corrida da key, relê o vencedor
        const startedAt = Date.now();
        try {
            const result = await this.em.fork().transactional((tem) =>
                this.process(tem, input, kind, money, payloadHash, inbox),
            );
            metrics.observeLatency(Date.now() - startedAt);
            if (result.idempotentReplay) metrics.inc(M.duplicates);
            else metrics.inc(M.transactions, { status: result.status });
            logEvent("info", "transação processada", {
                correlationId: input.correlationId, transactionId: result.transactionId,
                walletId: input.walletId, providerId: input.providerId,
            });
            return result;
        } catch (e) {
            if (e instanceof UniqueConstraintViolationException) {
                const winner = await this.findExisting(input, payloadHash);
                if (winner) { metrics.inc(M.duplicates); return winner; }
            }
            throw e;
        }
    }

    /**
     * Reprocessa uma transação PENDING_REFERENCE. Devolve "waiting" se a referência
     * ainda não está pronta, ou o status final se foi aplicada/rejeitada.
     */
    async retryPendingReference(transactionId: string, maxAttempts = 8): Promise<"waiting" | "done" | "skipped"> {
        return this.em.fork().transactional(async (em) => {
            const txs = new WagerTransactionRepository(em);
            const wallets = new WalletRepository(em);
            const ledger = new LedgerRepository(em);
            const outbox = new OutboxRepository(em);

            const probe = await txs.findById(transactionId);
            if (!probe) return "skipped";
            const wallet = await wallets.findByIdForUpdate(probe.walletId);
            if (!wallet) return "skipped";

            // Relê sob o lock: outro worker pode já ter resolvido.
            const tx = await txs.findById(transactionId);
            if (!tx || tx.status !== WagerTransactionStatus.PendingReference) return "skipped";

            const now = new Date();
            const correlationId = randomUUID();
            const ctx = () => ({ eventId: randomUUID(), correlationId, causationId: tx.id, occurredAt: now });
            const events: IntegrationEvent<unknown>[] = [];

            const check = await this.checkReference(txs, tx);
            if (check.type === "pending") {
                const attempts = (await txs.getReferenceAttempts(tx.id)) + 1;
                if (attempts < maxAttempts) {
                    const delay = Math.min(1000 * 2 ** attempts, 5 * 60_000);
                    await txs.scheduleReferenceAttempt(tx.id, attempts, new Date(now.getTime() + delay));
                    return "waiting";
                }
                tx.reject(FailureCode.ReferenceNotFound);
            } else if (check.type === "reject") {
                tx.reject(check.code);
            } else {
                try {
                    const direction = tx.ledgerDirectionFor(check.reference);
                    const mv = { entryId: randomUUID(), transactionId: tx.id, money: tx.money, at: now };
                    const entry = direction === LedgerDirection.Debit ? wallet.debit(mv) : wallet.credit(mv);
                    tx.markProcessed(check.reference.id, now);
                    ledger.insert(entry);
                    await wallets.save(wallet);
                    events.push(
                        WalletBalanceChanged.from(wallet.id, {
                            walletId: wallet.id, transactionId: tx.id, direction: entry.direction,
                            money: entry.money.toJSON(), balanceBefore: entry.balanceBefore.toJSON(),
                            balanceAfter: entry.balanceAfter.toJSON(), walletVersion: wallet.version,
                        }, ctx()),
                    );
                } catch (e) {
                    if (!(e instanceof InsufficientFundsError)) throw e;
                    tx.reject(FailureCode.ReversalWouldOverdraw);
                }
            }

            await txs.save(tx);
            const finalStatus = tx.status as WagerTransactionStatus;
            if (finalStatus === WagerTransactionStatus.Processed) {
                events.push(WagerTransactionProcessed.from(tx.id, {
                    transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                    externalTransactionId: tx.externalTransactionId, kind: tx.kind, money: tx.money.toJSON(),
                }, ctx()));
            } else {
                events.push(WagerTransactionRejected.from(tx.id, {
                    transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                    externalTransactionId: tx.externalTransactionId, kind: tx.kind, failureCode: tx.failureCode!,
                }, ctx()));
            }
            await txs.setResultingBalance(tx.id, wallet.balance);
            for (const ev of events) outbox.insert(OutboxMessage.enqueue(ev));
            return "done";
        });
    }

    // ---------------------------------------------------------------- núcleo
    private async process(
        em: EntityManager, input: SubmitTransactionInput,
        kind: WagerTransactionKind, money: Money, payloadHash: string,
        inbox?: InboxRef
    ): Promise<SubmitTransactionResult> {
        const wallets = new WalletRepository(em);
        const txs = new WagerTransactionRepository(em);
        const ledger = new LedgerRepository(em);
        const outbox = new OutboxRepository(em);

        // Trava a wallet ANTES de tudo: serializa quem disputa o mesmo saldo.
        const wallet = await wallets.findByIdForUpdate(input.walletId);
        if (!wallet) throw new WalletNotFoundError(`Wallet ${input.walletId} não encontrada`);

        // Releitura sob o lock: outra transação pode ter acabado de gravar a mesma key.
        const again = await txs.findByIdempotencyKey(input.idempotencyKey);
        if (again) {
            const saved = await txs.findResultingBalance(again.id);
            await this.recordInbox(em, inbox);
            return this.toReplay(again, payloadHash, saved ?? wallet.balance);
        }

        const now = new Date();
        const correlationId = input.correlationId ?? randomUUID();
        const tx = WagerTransaction.create({
            id: randomUUID(),
            providerId: input.providerId,
            externalTransactionId: input.externalTransactionId,
            idempotencyKey: input.idempotencyKey,
            payloadHash,
            walletId: wallet.id,
            playerId: input.playerId,
            roundId: input.roundId,
            gameId: input.gameId,
            kind,
            money,
            referenceExternalTransactionId: input.referenceExternalTransactionId,
            createdAt: now,
        });

        const events: IntegrationEvent<unknown>[] = [];
        const ctx = () => ({ eventId: randomUUID(), correlationId, causationId: tx.id, occurredAt: now });
        let txInserted = false;

        if (wallet.playerId !== input.playerId || wallet.currency !== money.currency) {
            tx.reject(FailureCode.WalletMismatch);
        } else if (!tx.affectsBalance()) {
            tx.markProcessed(undefined, now); // LOSS: registra sem mover saldo
        } else {
            let reference: WagerTransaction | undefined;

            if (tx.requiresReference()) {
                const check = await this.checkReference(txs, tx);
                if (check.type === "pending") tx.markPendingReference();
                else if (check.type === "reject") tx.reject(check.code);
                else reference = check.reference;
            }

            if (tx.status === WagerTransactionStatus.Pending) {
                try {
                    const direction = tx.ledgerDirectionFor(reference);
                    const mv = { entryId: randomUUID(), transactionId: tx.id, money, at: now };
                    const entry =
                        direction === LedgerDirection.Debit ? wallet.debit(mv) : wallet.credit(mv);
                    tx.markProcessed(reference?.id, now);
                    // A transação precisa existir antes do ledger (FK): insere e dá flush já.
                    txs.insert(tx);
                    await em.flush();
                    txInserted = true;
                    ledger.insert(entry);
                    await wallets.save(wallet);
                    events.push(
                        WalletBalanceChanged.from(wallet.id, {
                            walletId: wallet.id, transactionId: tx.id, direction: entry.direction,
                            money: entry.money.toJSON(), balanceBefore: entry.balanceBefore.toJSON(),
                            balanceAfter: entry.balanceAfter.toJSON(), walletVersion: wallet.version,
                        }, ctx()),
                    );
                } catch (e) {
                    if (!(e instanceof InsufficientFundsError)) throw e;
                    tx.reject(
                        tx.requiresReference() ? FailureCode.ReversalWouldOverdraw : FailureCode.InsufficientFunds,
                    );
                }
            }
        }

        if (tx.status === WagerTransactionStatus.Processed) {
            events.push(
                WagerTransactionProcessed.from(tx.id, {
                    transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                    externalTransactionId: tx.externalTransactionId, kind: tx.kind, money: money.toJSON(),
                }, ctx()),
            );
        } else if (tx.status === WagerTransactionStatus.Rejected) {
            events.push(
                WagerTransactionRejected.from(tx.id, {
                    transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                    externalTransactionId: tx.externalTransactionId, kind: tx.kind,
                    failureCode: tx.failureCode!,
                }, ctx()),
            );
        } else if (tx.status === WagerTransactionStatus.PendingReference) {
            events.push(
                WagerTransactionPendingReference.from(tx.id, {
                    transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                    externalTransactionId: tx.externalTransactionId,
                    referenceExternalTransactionId: tx.referenceExternalTransactionId!,
                }, ctx()),
            );
        }

        if (!txInserted) txs.insert(tx);
        await em.flush();
        if (tx.status === WagerTransactionStatus.PendingReference) {
            // primeira nova tentativa em 1s; o worker aplica o backoff nas seguintes
            await txs.scheduleReferenceAttempt(tx.id, 0, new Date(now.getTime() + 1000));
        }
        await txs.setResultingBalance(tx.id, wallet.balance);
        for (const ev of events) outbox.insert(OutboxMessage.enqueue(ev));

        for (const ev of events) outbox.insert(OutboxMessage.enqueue(ev));
        await this.recordInbox(em, inbox);

        return {
            transactionId: tx.id, status: tx.status, failureCode: tx.failureCode,
            balance: wallet.balance.toJSON(), idempotentReplay: false,
        };
    }

    /** Grava a inbox na MESMA transação do dinheiro, ledger e outbox. */
    private async recordInbox(em: EntityManager, inbox?: InboxRef): Promise<void> {
        if (inbox) await new InboxRepository(em).markProcessed(inbox, new Date());
    }

    // ---------------------------------------------------------------- replay
    private async findExisting(
        input: SubmitTransactionInput, payloadHash: string,
    ): Promise<SubmitTransactionResult | null> {
        const em = this.em.fork();
        const txs = new WagerTransactionRepository(em);
        const found =
            (await txs.findByIdempotencyKey(input.idempotencyKey)) ??
            (await txs.findByProviderExternalId(input.providerId, input.externalTransactionId));
        if (!found) return null;
        const wallet = await new WalletRepository(em).findById(found.walletId);
        const saved = await txs.findResultingBalance(found.id);
        return this.toReplay(found, payloadHash, saved ?? wallet!.balance);
    }

    private toReplay(found: WagerTransaction, payloadHash: string, balance: Money): SubmitTransactionResult {
        if (!found.matchesPayload(payloadHash)) {
            throw new IdempotencyConflictError("Idempotency key já usada com payload diferente");
        }
        return {
            transactionId: found.id, status: found.status, failureCode: found.failureCode,
            balance: balance.toJSON(), idempotentReplay: true,
        };
    }

    private parseKind(raw: string): WagerTransactionKind {
        if (raw === WagerTransactionKind.Opening) throw new UnsupportedKindError("OPENING é interno");
        const allowed = Object.values(WagerTransactionKind).filter(
            (k) => k !== WagerTransactionKind.Opening,
        ) as string[];
        if (!allowed.includes(raw)) throw new UnsupportedKindError(`kind não suportado: ${raw}`);
        return raw as WagerTransactionKind;
    }

    /** Resolve e valida a referência de um REFUND/ROLLBACK. */
    private async checkReference(
        txs: WagerTransactionRepository, tx: WagerTransaction,
    ): Promise<ReferenceCheck> {
        const ref = await txs.findByProviderExternalId(tx.providerId, tx.referenceExternalTransactionId!);
        if (!ref) return { type: "pending" };

        if (
            ref.walletId !== tx.walletId || ref.playerId !== tx.playerId ||
            ref.roundId !== tx.roundId || ref.money.currency !== tx.money.currency
        ) return { type: "reject", code: FailureCode.ReferenceMismatch };

        const K = WagerTransactionKind;
        const allowed = tx.kind === K.Refund ? [K.Bet] : [K.Bet, K.Win, K.Refund];
        if (!allowed.includes(ref.kind)) return { type: "reject", code: FailureCode.InvalidReferenceKind };

        if (
            ref.status === WagerTransactionStatus.Pending ||
            ref.status === WagerTransactionStatus.PendingReference
        ) return { type: "pending" };
        if (ref.status !== WagerTransactionStatus.Processed) {
            return { type: "reject", code: FailureCode.ReferenceNotProcessed };
        }

        if (!ref.money.equals(tx.money)) {
            return { type: "reject", code: FailureCode.ReversalAmountMismatch };
        }
        if (await txs.findReversal(ref.id)) return { type: "reject", code: FailureCode.AlreadyReversed };

        return { type: "ok", reference: ref };
    }
}