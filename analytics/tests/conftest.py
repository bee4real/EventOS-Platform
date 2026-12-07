"""Shared fixtures. All data here is SYNTHETIC and lives only in memory."""

from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

TOKEN = secrets.token_urlsafe(32)
NOW = datetime.now(UTC)


def snapshot(**overrides) -> dict:
    """One event snapshot in the shape the database query returns."""
    row = {
        "event_id": str(uuid4()),
        "status": "completed",
        "starts_at": NOW - timedelta(days=30),
        "capacity": 200,
        "is_synthetic": True,
        "weekend": False,
        "evening": True,
        "before_start": False,
        "paid": 80,
        "free": 20,
        "complimentary": 0,
        "valid": 100,
        "attended": 80,
        "check_ins": 80,
        "scan_attempts": 85,
    }
    row.update(overrides)
    row["valid"] = overrides.get("valid", row["paid"] + row["free"] + row["complimentary"])
    return row


def upcoming(**overrides) -> dict:
    """A Published event that has not started and has no check-ins (forecastable)."""
    defaults = {
        "status": "published",
        "starts_at": NOW + timedelta(days=7),
        "before_start": True,
        "attended": 0,
        "check_ins": 0,
        "scan_attempts": 0,
    }
    return snapshot(**{**defaults, **overrides})


class FakeSource:
    """Stands in for the read-only database; records the ids it was asked for."""

    def __init__(self, rows: list[dict] | None = None, fail: bool = False) -> None:
        self.rows = {row["event_id"]: row for row in rows or []}
        self.fail = fail
        self.requested: list[list[UUID]] = []

    def snapshots(self, event_ids: list[UUID]) -> dict[str, dict]:
        from app.db import DatabaseUnavailable

        self.requested.append(list(event_ids))
        if self.fail:
            raise DatabaseUnavailable("OperationalError")
        return {str(i): self.rows[str(i)] for i in event_ids if str(i) in self.rows}


@pytest.fixture
def settings() -> Settings:
    return Settings(service_token=TOKEN, database_url="postgres://user@localhost/none_test")


@pytest.fixture
def make_client(settings: Settings):
    def build(source: FakeSource) -> TestClient:
        return TestClient(create_app(settings, source))

    return build


@pytest.fixture
def auth() -> dict[str, str]:
    return {"X-Analytics-Token": TOKEN}
