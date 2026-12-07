// 017 — demo-feedback phase 4: analytics views for the new order kinds, and the organiser's
// entrance-load alert thresholds. See docs/academic/DEVELOPMENT-DECISIONS-AND-TOOLS.md §8 (FB-09, FB-10).
//
// Views keep their columns (new ones are appended), so the read-only analytics service and
// its queries keep working unchanged:
//   analytics_tickets   tickets of upgrade and gate-cash orders are PAID tickets ('purchase');
//                       an upgraded original ends at its upgrade time (cancelled_at), so it is
//                       never counted twice with its replacement.
//   analytics_orders    revenue = confirmed electronic payments: purchases AND upgrade balances.
//                       Cash recorded at the gate is flagged separately (is_cash), never revenue
//                       confirmed by EventOS.
//   analytics_event_revenue  paid_tickets counts seats and never re-counts an upgraded seat.
//   analytics_event_cash     new: cash recorded by gate staff, per ticket type.
//   analytics_check_ins      + method ('qr' / 'lookup').
//
// FB-09 thresholds are explainable rules the organiser can change, not safety limits:
//   share rule  one entrance takes at least alert_share_pct % of arrivals in the window
//               (only with 2+ entrances and at least alert_min_arrivals arrivals), or
//   rate rule   one entrance admits at least alert_rate_per_window people in the window
//               (optional: off when NULL).

const ANALYTICS_ROLE = 'eventos_analytics_ro';

export async function up(knex) {
  await knex.raw(`
    ALTER TABLE events
      ADD COLUMN alert_window_minutes smallint NOT NULL DEFAULT 10 CHECK (alert_window_minutes BETWEEN 5 AND 60),
      ADD COLUMN alert_share_pct smallint NOT NULL DEFAULT 60 CHECK (alert_share_pct BETWEEN 30 AND 100),
      ADD COLUMN alert_min_arrivals integer NOT NULL DEFAULT 20 CHECK (alert_min_arrivals BETWEEN 1 AND 10000),
      ADD COLUMN alert_rate_per_window integer CHECK (alert_rate_per_window BETWEEN 1 AND 100000);

    CREATE OR REPLACE VIEW analytics_orders AS
      SELECT id, event_id, ticket_type_id, kind, quantity, list_price_kes, unit_price_kes, total_kes,
             status, created_at, confirmed_at,
             (kind IN ('purchase', 'upgrade') AND status = 'confirmed' AND total_kes > 0) AS counts_as_revenue,
             CASE WHEN kind = 'complimentary' THEN list_price_kes * quantity ELSE 0 END AS waived_kes,
             seats,
             (kind = 'gate_cash') AS is_cash
        FROM orders;

    CREATE OR REPLACE VIEW analytics_tickets AS
      SELECT t.id, t.event_id, t.ticket_type_id,
             CASE WHEN o.kind IN ('upgrade', 'gate_cash') THEN 'purchase' ELSE o.kind END AS order_kind,
             t.status, t.issued_at, COALESCE(t.cancelled_at, t.upgraded_at) AS cancelled_at,
             o.kind AS source_kind
        FROM tickets t
        JOIN orders o ON o.id = t.order_id;

    CREATE OR REPLACE VIEW analytics_event_revenue AS
      SELECT event_id, ticket_type_id,
             count(*)::integer AS paid_orders,
             sum(CASE WHEN kind = 'upgrade' THEN 0 ELSE seats END)::integer AS paid_tickets,
             sum(total_kes)::bigint AS revenue_kes
        FROM orders
       WHERE kind IN ('purchase', 'upgrade') AND status = 'confirmed' AND total_kes > 0
       GROUP BY event_id, ticket_type_id;

    CREATE VIEW analytics_event_cash AS
      SELECT event_id, ticket_type_id,
             count(*)::integer      AS cash_orders,
             sum(seats)::integer    AS cash_tickets,
             sum(total_kes)::bigint AS cash_kes
        FROM orders
       WHERE kind = 'gate_cash'
       GROUP BY event_id, ticket_type_id;

    CREATE OR REPLACE VIEW analytics_check_ins AS
      SELECT id, ticket_id, event_id, entrance_label, checked_in_at, method
        FROM check_ins;
  `);
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        GRANT SELECT ON analytics_event_cash TO ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}

// Views return to their 006 definitions (appended columns are dropped by recreating them).
export async function down(knex) {
  await knex.raw(`
    DROP VIEW analytics_event_cash;
    DROP VIEW analytics_check_ins;
    CREATE VIEW analytics_check_ins AS
      SELECT id, ticket_id, event_id, entrance_label, checked_in_at FROM check_ins;
    CREATE OR REPLACE VIEW analytics_event_revenue AS
      SELECT event_id, ticket_type_id,
             count(*)::integer      AS paid_orders,
             sum(quantity)::integer AS paid_tickets,
             sum(total_kes)::bigint AS revenue_kes
        FROM orders
       WHERE kind = 'purchase' AND status = 'confirmed' AND total_kes > 0
       GROUP BY event_id, ticket_type_id;
    DROP VIEW analytics_tickets;
    CREATE VIEW analytics_tickets AS
      SELECT t.id, t.event_id, t.ticket_type_id, o.kind AS order_kind, t.status, t.issued_at, t.cancelled_at
        FROM tickets t JOIN orders o ON o.id = t.order_id;
    DROP VIEW analytics_orders;
    CREATE VIEW analytics_orders AS
      SELECT id, event_id, ticket_type_id, kind, quantity, list_price_kes, unit_price_kes, total_kes,
             status, created_at, confirmed_at,
             (kind = 'purchase' AND status = 'confirmed' AND total_kes > 0) AS counts_as_revenue,
             CASE WHEN kind = 'complimentary' THEN list_price_kes * quantity ELSE 0 END AS waived_kes
        FROM orders;
    ALTER TABLE events
      DROP COLUMN alert_rate_per_window,
      DROP COLUMN alert_min_arrivals,
      DROP COLUMN alert_share_pct,
      DROP COLUMN alert_window_minutes;
  `);
  // Recreated views lose their grants; restore them as 006 did.
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ANALYTICS_ROLE}') THEN
        GRANT SELECT ON analytics_check_ins, analytics_tickets, analytics_orders TO ${ANALYTICS_ROLE};
      END IF;
    END $$;
  `);
}
