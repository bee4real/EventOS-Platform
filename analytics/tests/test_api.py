"""The HTTP contract with Express (ARC-08): token, validation, refusals, no data leaks."""

from __future__ import annotations

from datetime import timedelta
from uuid import uuid4

import pytest

from app.config import ConfigError, load_settings
from tests.conftest import NOW, TOKEN, FakeSource, snapshot, upcoming

PATH = "/v1/forecasts"


def body(target: dict, training: list[dict]) -> dict:
    return {"eventId": target["event_id"], "trainingEventIds": [r["event_id"] for r in training]}


def test_health_needs_no_token_and_returns_no_data(make_client):
    res = make_client(FakeSource()).get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "service": "eventos-analytics"}


@pytest.mark.parametrize("token", [None, "", "wrong", TOKEN[:-1], TOKEN + "x", TOKEN.upper()])
def test_forecasts_need_the_exact_service_token(make_client, token):
    source = FakeSource([upcoming()])
    headers = {} if token is None else {"X-Analytics-Token": token}
    res = make_client(source).post(PATH, json=body(upcoming(), []), headers=headers)
    assert res.status_code == 401
    assert res.json() == {"error": "unauthorised"}
    assert source.requested == []  # the database is never touched


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"eventId": "not-a-uuid", "trainingEventIds": []},
        {"eventId": str(uuid4()), "trainingEventIds": [], "organiserId": str(uuid4())},
        {"eventId": str(uuid4()), "trainingEventIds": [str(uuid4())] * 2},
        {"eventId": str(uuid4()), "trainingEventIds": [str(uuid4()) for _ in range(201)]},
    ],
)
def test_malformed_requests_are_rejected_without_echoing_values(make_client, auth, payload):
    res = make_client(FakeSource()).post(PATH, json=payload, headers=auth)
    assert res.status_code == 422
    assert res.json()["error"] == "validation_failed"
    assert "not-a-uuid" not in res.text and "organiserId" not in str(res.json().get("input"))
    assert all(set(issue) == {"loc", "type"} for issue in res.json()["issues"])


def test_an_event_cannot_train_on_itself(make_client, auth):
    target = upcoming()
    res = make_client(FakeSource([target])).post(
        PATH,
        json={"eventId": target["event_id"], "trainingEventIds": [target["event_id"]]},
        headers=auth,
    )
    assert res.status_code == 422


def test_unknown_event_is_404(make_client, auth):
    res = make_client(FakeSource()).post(PATH, json=body(upcoming(), []), headers=auth)
    assert res.status_code == 404 and res.json() == {"error": "event_not_found"}


@pytest.mark.parametrize(
    "target",
    [
        upcoming(status="draft"),
        upcoming(status="ongoing"),
        upcoming(status="completed"),
        upcoming(status="cancelled"),
        upcoming(before_start=False),
        upcoming(check_ins=1),
    ],
)
def test_frozen_or_unpublished_events_are_not_forecast(make_client, auth, target):
    res = make_client(FakeSource([target])).post(PATH, json=body(target, []), headers=auth)
    assert res.status_code == 409 and res.json() == {"error": "event_not_forecastable"}


@pytest.mark.parametrize(
    "bad",
    [
        snapshot(status="published"),
        snapshot(status="cancelled"),
        snapshot(is_synthetic=False),  # target is synthetic: never mix real and synthetic
        snapshot(starts_at=NOW + timedelta(days=30)),  # after the target: future data
    ],
)
def test_training_events_must_be_earlier_completed_events_of_the_same_kind(make_client, auth, bad):
    target = upcoming()
    res = make_client(FakeSource([target, snapshot(), bad])).post(
        PATH, json=body(target, [snapshot(), bad]), headers=auth
    )
    assert res.status_code == 422 and res.json() == {"error": "invalid_training_events"}


def test_missing_training_event_is_rejected(make_client, auth):
    target = upcoming()
    res = make_client(FakeSource([target])).post(
        PATH, json=body(target, [snapshot()]), headers=auth
    )
    assert res.status_code == 422


def test_database_failure_is_503_without_details(make_client, auth):
    res = make_client(FakeSource(fail=True)).post(PATH, json=body(upcoming(), []), headers=auth)
    assert res.status_code == 503 and res.json() == {"error": "database_unavailable"}


def test_a_forecast_contains_only_aggregate_figures(make_client, auth):
    target = upcoming()
    training = [snapshot(starts_at=NOW - timedelta(days=10 * i)) for i in range(1, 6)]
    source = FakeSource([target, *training])
    res = make_client(source).post(PATH, json=body(target, training), headers=auth)
    assert res.status_code == 200
    data = res.json()
    assert data["eventId"] == target["event_id"]
    assert data["method"] == "baseline" and data["training"]["events"] == 5
    assert set(data) == {
        "eventId", "modelVersion", "method", "training", "inputs", "expectedAttendance",
        "expectedRate", "expectedNoShowRate", "range", "validation", "explanation", "warnings",
    }  # fmt: skip
    # The service asked the database only for the ids Express sent.
    assert [str(i) for i in source.requested[0]] == [target["event_id"]] + [
        r["event_id"] for r in training
    ]


def test_settings_refuse_placeholders_and_short_tokens():
    url = "postgres://ro@localhost/eventos_dev"
    for token in (None, "", "<shared-secret-between-backend-and-analytics>", "short"):
        with pytest.raises(ConfigError) as caught:
            load_settings({"ANALYTICS_SERVICE_TOKEN": token or "", "ANALYTICS_DATABASE_URL": url})
        assert (token or "<none>") not in str(caught.value) or not token
    with pytest.raises(ConfigError):
        load_settings({"ANALYTICS_SERVICE_TOKEN": TOKEN, "ANALYTICS_DATABASE_URL": "<url>"})
    settings = load_settings({"ANALYTICS_SERVICE_TOKEN": TOKEN, "ANALYTICS_DATABASE_URL": url})
    assert TOKEN not in repr(settings) and url not in repr(settings)
