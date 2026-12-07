// 010 — durable inbox for Daraja STK callbacks (Stage 10 reliability, approved 2026-11-13).
//
// Every callback that passes the secret-token check is stored here BEFORE it is
// acknowledged, so a restart can no longer lose an early callback or its receipt. Rows hold
// parsed fields only (never the raw payload). Exact repeats collapse to one row. This is a
// temporary inbox, not an audit table: the audit record stays in payment_attempts, and rows
// are deleted by the retention job (processed: 30 days; unmatched/mismatched: 90 days).

const ANALYTICS_ROLE = 'eventos_analytics_ro';

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE mpesa_callbacks (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      received_at         timestamptz NOT NULL DEFAULT now(),
      checkout_request_id text NOT NULL CHECK (length(checkout_request_id) BETWEEN 1 AND 100),
      merchant_request_id text NOT NULL CHECK (length(merchant_request_id) BETWEEN 1 AND 100),
      result_code         integer NOT NULL,
      amount_kes          integer CHECK (amount_kes >= 1),
      receipt_number      text CHECK (receipt_number ~ '^[A-Z0-9]{8,12}$'),
      phone_number        text CHECK (phone_number ~ '^254[0-9]{9}$'),
      payment_attempt_id  uuid REFERENCES payment_attempts (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      processed_at        timestamptz,
      outcome             text CHECK (outcome IN ('linked', 'adopted', 'mismatched', 'unmatched'))
    );

    -- Exact repeats from Daraja collapse to one row.
    CREATE UNIQUE INDEX mpesa_callbacks_dedupe_key
      ON mpesa_callbacks (checkout_request_id, result_code, COALESCE(receipt_number, ''));
    CREATE INDEX mpesa_callbacks_unprocessed_idx ON mpesa_callbacks (received_at)
      WHERE processed_at IS NULL;

    REVOKE ALL ON mpesa_callbacks FROM PUBLIC;
  `);

  // DO blocks cannot take bind parameters; ANALYTICS_ROLE is a fixed constant defined in
  // this file (never user input), so it is written into the statement.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        REVOKE ALL ON mpesa_callbacks FROM ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  await knex.raw('DROP TABLE mpesa_callbacks;');
}
