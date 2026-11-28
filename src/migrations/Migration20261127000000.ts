import { Migration } from "@mikro-orm/migrations";

export class Migration20261127000000 extends Migration {
  override async up(): Promise<void> {
    // ---------- wallets ----------
    this.addSql(`
      CREATE TABLE wallets (
        id          uuid PRIMARY KEY,
        player_id   uuid NOT NULL,
        currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        balance     numeric(19,2) NOT NULL CONSTRAINT wallets_balance_non_negative CHECK (balance >= 0),
        version     integer NOT NULL CHECK (version >= 1),
        created_at  timestamptz NOT NULL,
        updated_at  timestamptz NOT NULL,
        CONSTRAINT wallets_player_currency_uq UNIQUE (player_id, currency)
      );
    `);

    // ---------- wager_transactions ----------
    this.addSql(`
      CREATE TABLE wager_transactions (
        id                                 uuid PRIMARY KEY,
        provider_id                        text NOT NULL,
        external_transaction_id            text NOT NULL,
        idempotency_key                    text NOT NULL,
        payload_hash                       text NOT NULL,
        wallet_id                          uuid NOT NULL REFERENCES wallets(id),
        player_id                          uuid NOT NULL,
        round_id                           text NOT NULL,
        game_id                            text NOT NULL,
        kind                               text NOT NULL
          CHECK (kind IN ('OPENING','BET','WIN','LOSS','REFUND','ROLLBACK')),
        amount                             numeric(19,2) NOT NULL CHECK (amount > 0),
        currency                           char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        reference_external_transaction_id  text,
        reference_transaction_id           uuid REFERENCES wager_transactions(id),
        status                             text NOT NULL
          CHECK (status IN ('PENDING','PENDING_REFERENCE','PROCESSED','REJECTED','FAILED')),
        failure_code                       text,
        created_at                         timestamptz NOT NULL,
        processed_at                       timestamptz,
        reference_attempts                 integer NOT NULL DEFAULT 0,
        next_reference_attempt_at          timestamptz,

        CONSTRAINT wager_tx_idempotency_key_uq UNIQUE (idempotency_key),
        CONSTRAINT wager_tx_provider_external_uq UNIQUE (provider_id, external_transaction_id),
        CONSTRAINT wager_tx_reference_required_chk
          CHECK ((kind IN ('REFUND','ROLLBACK')) = (reference_external_transaction_id IS NOT NULL)),
        CONSTRAINT wager_tx_failure_code_chk
          CHECK ((status IN ('REJECTED','FAILED')) = (failure_code IS NOT NULL)),
        CONSTRAINT wager_tx_processed_at_chk
          CHECK ((status = 'PROCESSED') = (processed_at IS NOT NULL)),
        CONSTRAINT wager_tx_reference_id_chk
          CHECK (reference_transaction_id IS NULL OR status = 'PROCESSED')
      );
    `);

    // Uma referência só pode ser revertida uma vez por tipo de operação.
    this.addSql(`
      CREATE UNIQUE INDEX wager_tx_one_reversal_per_reference_uq
        ON wager_transactions (reference_transaction_id, kind)
        WHERE status = 'PROCESSED' AND reference_transaction_id IS NOT NULL
          AND kind IN ('REFUND','ROLLBACK');
    `);
    // Worker de PENDING_REFERENCE busca só as pendentes vencidas.
    this.addSql(`
      CREATE INDEX wager_tx_pending_reference_idx
        ON wager_transactions (next_reference_attempt_at)
        WHERE status = 'PENDING_REFERENCE';
    `);
    this.addSql(`CREATE INDEX wager_tx_wallet_idx ON wager_transactions (wallet_id);`);

    // ---------- wallet_ledger_entries ----------
    this.addSql(`
      CREATE TABLE wallet_ledger_entries (
        id              uuid PRIMARY KEY,
        wallet_id       uuid NOT NULL REFERENCES wallets(id),
        transaction_id  uuid NOT NULL REFERENCES wager_transactions(id),
        direction       text NOT NULL CHECK (direction IN ('DEBIT','CREDIT')),
        amount          numeric(19,2) NOT NULL CHECK (amount > 0),
        currency        char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        balance_before  numeric(19,2) NOT NULL CHECK (balance_before >= 0),
        balance_after   numeric(19,2) NOT NULL CHECK (balance_after >= 0),
        created_at      timestamptz NOT NULL,
        CONSTRAINT ledger_one_entry_per_wallet_tx_uq UNIQUE (wallet_id, transaction_id),
        CONSTRAINT ledger_arithmetic_chk CHECK (
          (direction = 'CREDIT' AND balance_before + amount = balance_after) OR
          (direction = 'DEBIT'  AND balance_before - amount = balance_after)
        )
      );
    `);
    // Paginação por cursor estável (created_at, id).
    this.addSql(`
      CREATE INDEX ledger_wallet_cursor_idx
        ON wallet_ledger_entries (wallet_id, created_at, id);
    `);
    // Imutabilidade: nenhum UPDATE ou DELETE passa.
    this.addSql(`
      CREATE FUNCTION prevent_ledger_mutation() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'wallet_ledger_entries é append-only (% bloqueado)', TG_OP;
      END;
      $$ LANGUAGE plpgsql;
    `);
    this.addSql(`
      CREATE TRIGGER ledger_immutable_trg
        BEFORE UPDATE OR DELETE ON wallet_ledger_entries
        FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();
    `);

    // ---------- inbox ----------
    this.addSql(`
      CREATE TABLE inbox_messages (
        consumer_name  text NOT NULL,
        message_id     text NOT NULL,
        payload_hash   text NOT NULL,
        received_at    timestamptz NOT NULL,
        processed_at   timestamptz,
        PRIMARY KEY (consumer_name, message_id)
      );
    `);

    // ---------- outbox ----------
    this.addSql(`
      CREATE TABLE outbox_messages (
        id               uuid PRIMARY KEY,
        aggregate_id     text NOT NULL,
        event_type       text NOT NULL,
        payload          jsonb NOT NULL,
        occurred_at      timestamptz NOT NULL,
        attempts         integer NOT NULL DEFAULT 0,
        next_attempt_at  timestamptz,
        published_at     timestamptz
      );
    `);
    this.addSql(`
      CREATE INDEX outbox_pending_idx
        ON outbox_messages (next_attempt_at, occurred_at)
        WHERE published_at IS NULL;
    `);
  }

  override async down(): Promise<void> {
    this.addSql(`DROP TABLE IF EXISTS outbox_messages;`);
    this.addSql(`DROP TABLE IF EXISTS inbox_messages;`);
    this.addSql(`DROP TRIGGER IF EXISTS ledger_immutable_trg ON wallet_ledger_entries;`);
    this.addSql(`DROP TABLE IF EXISTS wallet_ledger_entries;`);
    this.addSql(`DROP FUNCTION IF EXISTS prevent_ledger_mutation();`);
    this.addSql(`DROP TABLE IF EXISTS wager_transactions;`);
    this.addSql(`DROP TABLE IF EXISTS wallets;`);
  }
}