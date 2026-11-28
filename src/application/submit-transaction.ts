import { randomUUID } from "crypto";
import { EntityManager, UniqueConstraintViolationException } from "@mikro-orm/postgresql";
import { Money, MoneyProps } from "../domain/money";
import { Wallet } from "../domain/wallet";
import { WagerTransaction, WagerTransactionKind, WagerTransactionStatus } from "../domain/wager-transaction";
import { FailureCode } from "../domain/failure-code";
import { computePayloadHash } from "../domain/payload-hash";
import { OutboxMessage } from "../domain/outbox-message";
import {
    WagerTransactionProcessed, WagerTransactionRejected, WalletBalanceChanged, IntegrationEvent,
} from "../domain/events";
import {
    IdempotencyConflictError, InsufficientFundsError, UnsupportedKindError, WalletNotFoundError,
} from "../domain/errors";
import {
    WalletRepository, WagerTransactionRepository, LedgerRepository, OutboxRepository,
} from "../infrastructure/persistence/repositories";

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

    async execute(input: SubmitTransactionInput): Promise<SubmitTransactionResult> {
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
        if (existing) return existing;

        // 2) tenta processar; se perder a corrida da key, relê o vencedor
        try {
            return await this.em.fork().transactional((tem) =>
                this.process(tem, input, kind, money, payloadHash),
            );
        } catch (e) {
            if (e instanceof UniqueConstraintViolationException) {
                const winner = await this.findExisting(input, payloadHash);
                if (winner) return winner;
            }
            throw e;
        }
    }

    // ---------------------------------------------------------------- núcleo
    private async process(
        em: EntityManager, input: SubmitTransactionInput,
        kind: WagerTransactionKind, money: Money, payloadHash: string,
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
            try {
                const entry =
                    tx.ledgerDirectionFor() === "DEBIT"
                        ? wallet.debit({ entryId: randomUUID(), transactionId: tx.id, money, at: now })
                        : wallet.credit({ entryId: randomUUID(), transactionId: tx.id, money, at: now });
                tx.markProcessed(undefined, now);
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
                tx.reject(FailureCode.InsufficientFunds);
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
        }

        if (!txInserted) txs.insert(tx);
        await em.flush();
        await txs.setResultingBalance(tx.id, wallet.balance);
        for (const ev of events) outbox.insert(OutboxMessage.enqueue(ev));

        return {
            transactionId: tx.id, status: tx.status, failureCode: tx.failureCode,
            balance: wallet.balance.toJSON(), idempotentReplay: false,
        };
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
        const allowed = [
            WagerTransactionKind.Bet, WagerTransactionKind.Win, WagerTransactionKind.Loss,
        ] as string[];
        if (raw === WagerTransactionKind.Opening) throw new UnsupportedKindError("OPENING é interno");
        if (!allowed.includes(raw)) throw new UnsupportedKindError(`kind não suportado: ${raw}`);
        return raw as WagerTransactionKind;
    }
}