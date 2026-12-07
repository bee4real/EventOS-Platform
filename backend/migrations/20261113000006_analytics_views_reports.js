// 006 — analytics results and the read-only analytics views.
// See docs/analysis/DECISIONS.md (AN-01–AN-07, DB-13, FR-14, TKT-01, TKT-02, PAY-12).
//
// The analytics role gets SELECT on these views only, never on the base tables, so it cannot
// see QR tokens, phone numbers, user details or payment records. The views are owned by the
// migration role and are not SECURITY DEFINER functions.

// The read-only role created by backend/db/setup/dev-database-setup.sql. If a database has
// no such role (e.g. a hosted environment set up differently), grants are skipped.
const ANALYTICS_ROLE = 'eventos_analytics_ro';

const VIEWS = [
  'analytics_events',
  'analytics_ticket_types',
  'analytics_orders',
  'analytics_tickets',
  'analytics_event_revenue',
  'analytics_check_ins',
  'analytics_scan_attempts',
];

export async function up(knex) {
  await knex.raw(`
    CREATE TABLE analytics_reports (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id      uuid NOT NULL REFERENCES events (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      stage         text NOT NULL CHECK (stage IN ('pre_event', 'during_event', 'post_event')),
      metrics       jsonb NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
      model_version text NOT NULL CHECK (length(btrim(model_version)) BETWEEN 1 AND 60),
      is_synthetic  boolean NOT NULL DEFAULT false,                -- AN-06
      generated_at  timestamptz NOT NULL DEFAULT now(),
      created_at    timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX analytics_reports_event_stage_idx ON analytics_reports (event_id, stage, generated_at);

    CREATE VIEW analytics_events AS
      SELECT id, title, venue, starts_at, ends_at, capacity, status, is_synthetic, created_at
        FROM events;

    CREATE VIEW analytics_ticket_types AS
      SELECT id, event_id, name, price_kes, is_public, quantity_total, quantity_issued, quantity_reserved
        FROM ticket_types;

    -- Revenue = confirmed paid orders only. Free claims, complimentary orders, zero-value
    -- orders and refund-due payments are never revenue (TKT-01, TKT-02, PAY-11, PAY-12).
    CREATE VIEW analytics_orders AS
      SELECT id, event_id, ticket_type_id, kind, quantity, list_price_kes, unit_price_kes, total_kes,
             status, created_at, confirmed_at,
             (kind = 'purchase' AND status = 'confirmed' AND total_kes > 0) AS counts_as_revenue,
             CASE WHEN kind = 'complimentary' THEN list_price_kes * quantity ELSE 0 END AS waived_kes
        FROM orders;

    CREATE VIEW analytics_tickets AS
      SELECT t.id, t.event_id, t.ticket_type_id, o.kind AS order_kind, t.status, t.issued_at, t.cancelled_at
        FROM tickets t
        JOIN orders o ON o.id = t.order_id;

    CREATE VIEW analytics_event_revenue AS
      SELECT event_id, ticket_type_id,
             count(*)::integer      AS paid_orders,
             sum(quantity)::integer AS paid_tickets,
             sum(total_kes)::bigint AS revenue_kes
        FROM orders
       WHERE kind = 'purchase' AND status = 'confirmed' AND total_kes > 0
       GROUP BY event_id, ticket_type_id;

    CREATE VIEW analytics_check_ins AS
      SELECT id, ticket_id, event_id, entrance_label, checked_in_at
        FROM check_ins;

    CREATE VIEW analytics_scan_attempts AS
      SELECT id, event_id, entrance_label, outcome, scanned_at
        FROM scan_attempts;
  `);

  // DO blocks cannot take bind parameters; ANALYTICS_ROLE and VIEWS are fixed constants
  // defined in this file (never user input), so they are written into the statement.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        GRANT SELECT ON ${[...VIEWS, 'analytics_reports'].join(', ')} TO ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP VIEW analytics_scan_attempts;
    DROP VIEW analytics_check_ins;
    DROP VIEW analytics_event_revenue;
    DROP VIEW analytics_tickets;
    DROP VIEW analytics_orders;
    DROP VIEW analytics_ticket_types;
    DROP VIEW analytics_events;
    DROP TABLE analytics_reports;
  `);
}
