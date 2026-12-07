"""The read-only role on the TEST database (DB-13). Skipped when no test database URL can be
determined (see app.config.readonly_test_database_url); never prints connection details."""

from __future__ import annotations

from uuid import uuid4

import psycopg
import pytest

from app.config import readonly_test_database_url
from app.db import SNAPSHOT_SQL, PostgresSource

pytestmark = pytest.mark.db

URL = readonly_test_database_url()
needs_db = pytest.mark.skipif(URL is None, reason="no read-only TEST database URL configured")


def test_the_query_reads_only_approved_views():
    sql = SNAPSHOT_SQL.lower()
    for view in (
        "analytics_events",
        "analytics_tickets",
        "analytics_check_ins",
        "analytics_scan_attempts",
    ):
        assert view in sql
    for forbidden in (
        "analytics_orders",
        "analytics_event_revenue",
        " tickets ",
        " orders",
        "users",
        "payment",
    ):
        assert forbidden not in sql


@needs_db
def test_the_role_reads_views_but_not_base_tables_and_cannot_write():
    with psycopg.connect(URL, connect_timeout=5) as conn:
        conn.read_only = True
        with conn.cursor() as cur:
            cur.execute("SELECT current_user, current_setting('transaction_read_only')")
            role, read_only = cur.fetchone()
            assert role == "eventos_analytics_ro" and read_only == "on"
            cur.execute("SELECT count(*) FROM analytics_events")
        for statement in (
            "SELECT 1 FROM tickets LIMIT 1",
            "SELECT 1 FROM orders LIMIT 1",
            "SELECT 1 FROM users LIMIT 1",
            "INSERT INTO analytics_reports (event_id, stage, metrics, model_version) "
            "VALUES (gen_random_uuid(), 'pre_event', '{}', 'x')",
        ):
            conn.rollback()
            with conn.cursor() as cur, pytest.raises(psycopg.Error):
                cur.execute(statement)


@needs_db
def test_the_snapshot_query_runs_and_ignores_unknown_events():
    assert PostgresSource(URL).snapshots([uuid4(), uuid4()]) == {}
