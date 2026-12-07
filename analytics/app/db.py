"""Read-only data access (DB-13, AN-07; Stage 13 security plan).

Connects as the read-only analytics role and additionally marks every session read-only.
Reads ONLY analytics_events, analytics_tickets, analytics_check_ins and analytics_scan_attempts
(counts), never analytics_orders or any table holding personal or payment details. Queries
are parameterised; event ids come from Express, which has already checked ownership.
"""

from __future__ import annotations

from typing import Protocol
from uuid import UUID

import psycopg
from psycopg.rows import dict_row

# One row per requested event, AS AT ITS FREEZE POINT: the earlier of its start and its first
# successful check-in (LEAST ignores NULL, so an event without check-ins freezes at its
# start). For an upcoming event that is its start, so "valid at freeze" equals "valid now".
SNAPSHOT_SQL = """
WITH ev AS (
  SELECT e.id, e.status, e.starts_at, e.capacity, e.is_synthetic,
         LEAST(e.starts_at,
               (SELECT min(c.checked_in_at) FROM analytics_check_ins c WHERE c.event_id = e.id))
           AS freeze_at,
         extract(isodow FROM e.starts_at AT TIME ZONE 'Africa/Nairobi')::int AS isodow,
         extract(hour FROM e.starts_at AT TIME ZONE 'Africa/Nairobi')::int AS start_hour
    FROM analytics_events e
   WHERE e.id = ANY(%(ids)s)
),
tk AS (
  SELECT t.event_id, t.order_kind,
         (t.issued_at < ev.freeze_at
          AND (t.cancelled_at IS NULL OR t.cancelled_at >= ev.freeze_at)) AS valid_at_freeze,
         EXISTS (SELECT 1 FROM analytics_check_ins c WHERE c.ticket_id = t.id) AS attended
    FROM analytics_tickets t
    JOIN ev ON ev.id = t.event_id
)
SELECT ev.id::text AS event_id, ev.status, ev.starts_at, ev.capacity, ev.is_synthetic,
       ev.isodow IN (6, 7) AS weekend,
       ev.start_hour >= 17 AS evening,
       clock_timestamp() < ev.starts_at AS before_start,
       count(*) FILTER (WHERE tk.valid_at_freeze AND tk.order_kind = 'purchase')::int AS paid,
       count(*) FILTER (WHERE tk.valid_at_freeze AND tk.order_kind = 'free_claim')::int AS free,
       count(*) FILTER (WHERE tk.valid_at_freeze AND tk.order_kind = 'complimentary')::int
         AS complimentary,
       count(*) FILTER (WHERE tk.valid_at_freeze)::int AS valid,
       count(*) FILTER (WHERE tk.valid_at_freeze AND tk.attended)::int AS attended,
       (SELECT count(*) FROM analytics_check_ins c WHERE c.event_id = ev.id)::int AS check_ins,
       (SELECT count(*) FROM analytics_scan_attempts s WHERE s.event_id = ev.id)::int
         AS scan_attempts
  FROM ev
  LEFT JOIN tk ON tk.event_id = ev.id
 GROUP BY ev.id, ev.status, ev.starts_at, ev.capacity, ev.is_synthetic, ev.isodow,
          ev.start_hour
"""


class DatabaseUnavailable(Exception):
    """The database could not be reached or the query failed (details are not exposed)."""


class SnapshotSource(Protocol):
    def snapshots(self, event_ids: list[UUID]) -> dict[str, dict]: ...


class PostgresSource:
    def __init__(self, url: str) -> None:
        self._url = url

    def __repr__(self) -> str:
        return "PostgresSource(url=***)"

    def snapshots(self, event_ids: list[UUID]) -> dict[str, dict]:
        """Snapshots keyed by event id; ids that do not exist are simply absent."""
        try:
            with psycopg.connect(self._url, connect_timeout=5, row_factory=dict_row) as conn:
                conn.read_only = True
                with conn.cursor() as cur:
                    cur.execute(SNAPSHOT_SQL, {"ids": list(event_ids)})
                    rows = cur.fetchall()
        except psycopg.Error as error:
            raise DatabaseUnavailable(type(error).__name__) from None
        return {row["event_id"]: row for row in rows}
