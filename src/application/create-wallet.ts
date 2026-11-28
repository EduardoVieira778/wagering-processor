import { randomUUID } from "crypto";
import { EntityManager, UniqueConstraintViolationException } from "@mikro-orm/postgresql";
import { Money, MoneyProps } from "../domain/money";
import { Wallet } from "../domain/wallet";
import { WalletLedgerEntry, LedgerDirection } from "../domain/ledger-entry";
import { WagerTransaction, WagerTransactionKind } from "../domain/wager-transaction";
import { OutboxMessage } from "../domain/outbox-message";
import { WalletBalanceChanged, WagerTransactionProcessed } from "../domain/events";
import { InvalidInputError, WalletAlreadyExistsError } from "../domain/errors";
import {
    WalletRepository, WagerTransactionRepository, LedgerRepository, OutboxRepository,
} from "../infrastructure/persistence/repositories";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CreateWalletInput {
    playerId: string;
    initialBalance: MoneyProps;
}

export interface CreateWalletResult {
    id: string;
    playerId: string;
    balance: MoneyProps;
    version: number;
}

export class CreateWalletUseCase {
    constructor(private readonly em: EntityManager) { }

    async execute(input: CreateWalletInput): Promise<CreateWalletResult> {
        if (!input || typeof input.playerId !== "string" || !UUID.test(input.playerId)) {
            throw new InvalidInputError("playerId deve ser um UUID");
        }
        if (!input.initialBalance) throw new InvalidInputError("initialBalance é obrigatório");

        const initial = Money.from(input.initialBalance);
        const now = new Date();
        const wallet = Wallet.open({ id: randomUUID(), playerId: input.playerId, initialBalance: initial, now });

        try {
            await this.em.fork().transactional(async (em) => {
                const wallets = new WalletRepository(em);
                const txs = new WagerTransactionRepository(em);
                const ledger = new LedgerRepository(em);
                const outbox = new OutboxRepository(em);

                wallets.insert(wallet);
                await em.flush(); // a FK das próximas tabelas exige a wallet já gravada

                if (initial.isZero()) return; // sem saldo inicial: sem OPENING nem ledger

                const tx = WagerTransaction.create({
                    id: randomUUID(),
                    providerId: "internal",
                    externalTransactionId: `opening:${wallet.id}`,
                    idempotencyKey: `internal:opening:${wallet.id}`,
                    payloadHash: "opening",
                    walletId: wallet.id,
                    playerId: wallet.playerId,
                    roundId: "opening",
                    gameId: "opening",
                    kind: WagerTransactionKind.Opening,
                    money: initial,
                    createdAt: now,
                });
                tx.markProcessed(undefined, now);
                txs.insert(tx);
                await em.flush();

                const entry = WalletLedgerEntry.create({
                    id: randomUUID(),
                    walletId: wallet.id,
                    transactionId: tx.id,
                    direction: LedgerDirection.Credit,
                    money: initial,
                    balanceBefore: Money.zero(initial.currency),
                    balanceAfter: initial,
                    createdAt: now,
                });
                ledger.insert(entry);
                await txs.setResultingBalance(tx.id, initial);

                const correlationId = randomUUID();
                const ctx = () => ({ eventId: randomUUID(), correlationId, causationId: tx.id, occurredAt: now });
                outbox.insert(OutboxMessage.enqueue(
                    WalletBalanceChanged.from(wallet.id, {
                        walletId: wallet.id, transactionId: tx.id, direction: entry.direction,
                        money: entry.money.toJSON(), balanceBefore: entry.balanceBefore.toJSON(),
                        balanceAfter: entry.balanceAfter.toJSON(), walletVersion: wallet.version,
                    }, ctx()),
                ));
                outbox.insert(OutboxMessage.enqueue(
                    WagerTransactionProcessed.from(tx.id, {
                        transactionId: tx.id, walletId: wallet.id, providerId: tx.providerId,
                        externalTransactionId: tx.externalTransactionId, kind: tx.kind, money: initial.toJSON(),
                    }, ctx()),
                ));
            });
        } catch (e) {
            if (e instanceof UniqueConstraintViolationException) {
                throw new WalletAlreadyExistsError("Já existe wallet para este playerId e moeda");
            }
            throw e;
        }

        return {
            id: wallet.id, playerId: wallet.playerId,
            balance: wallet.balance.toJSON(), version: wallet.version,
        };
    }
}