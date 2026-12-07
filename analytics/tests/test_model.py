"""Forecasting rules (D1, D2, D5, U1, U2): thresholds, validation, ranges, edge cases.
All histories here are SYNTHETIC test data built in memory."""

from __future__ import annotations

from datetime import timedelta

import numpy as np
import pandas as pd
import pytest

from app import model
from app.features import to_frame, usable_history, with_inputs
from tests.conftest import NOW, snapshot, upcoming


def history(n: int, rate=lambda i, weekend: 0.8, weekend=lambda i: i % 2 == 0) -> list[dict]:
    """n completed events in time order; attended = rate x 100 valid tickets."""
    rows = []
    for i in range(n):
        w = weekend(i)
        attended = int(round(rate(i, w) * 100))
        rows.append(
            snapshot(
                starts_at=NOW - timedelta(days=10 * (n - i)),
                weekend=w,
                paid=80,
                free=20,
                attended=attended,
                check_ins=attended,
                scan_attempts=100,
            )
        )
    return rows


def weekend_driven(i: int, weekend: bool) -> float:
    return 0.95 if weekend else 0.45


@pytest.mark.parametrize("events", [0, 1, 2])
def test_fewer_than_three_events_use_the_synthetic_fallback(events):
    result = model.forecast(upcoming(), history(events))
    assert result["method"] == "synthetic_prior"
    assert result["modelVersion"] == "prior-synthetic-v1"
    assert result["training"] == {"source": "synthetic_prior", "events": 600, "excluded": {}}
    assert "insufficient_history" in result["warnings"]
    assert result["range"] is None  # never a range from simulated data
    assert result["explanation"]["kind"] == "regression"
    assert 0 <= result["expectedAttendance"] <= 100


@pytest.mark.parametrize("events", [3, 10, 19])
def test_three_to_nineteen_events_use_the_historical_rate(events):
    # Even with a strong weekend pattern Ridge is not eligible below 20 events.
    result = model.forecast(upcoming(weekend=True), history(events, rate=weekend_driven))
    assert result["method"] == "baseline"
    assert result["modelVersion"] == "baseline-rate-v1"
    assert result["training"]["source"] == "own_synthetic"
    assert result["training"]["events"] == events
    assert result["validation"]["ridgeMae"] is None
    assert result["explanation"]["kind"] == "historical_rate"
    assert result["range"] is None and "range_unavailable" in result["warnings"]


def test_ridge_is_used_when_it_beats_the_baseline_by_five_percent():
    result = model.forecast(upcoming(weekend=True), history(25, rate=weekend_driven))
    v = result["validation"]
    assert v["scheme"] == "time_ordered_event_level"
    assert v["ridgeMae"] <= 0.95 * v["baselineMae"]
    assert result["method"] == "ridge" and result["modelVersion"] == "ridge-v1"
    assert result["expectedRate"] > 0.8  # learned the weekend effect
    labels = {e["input"] for e in result["explanation"]["effects"]}
    assert labels == {"share_free", "share_complimentary", "weekend", "evening", "log_valid"}


def test_the_baseline_stays_when_ridge_cannot_improve_on_it():
    result = model.forecast(upcoming(), history(25))  # every event exactly 80%
    assert result["validation"]["baselineMae"] == 0
    assert result["method"] == "baseline"
    assert result["expectedRate"] == 0.8


@pytest.mark.parametrize(
    ("baseline", "ridge", "wins"),
    [(100, 95.0, True), (100, 95.01, False), (100, 50, True), (0, 0, False), (10, 10, False)],
)
def test_ridge_needs_at_least_five_percent_lower_error(baseline, ridge, wins):
    assert model.ridge_wins(baseline, ridge) is wins


def real(rows: list[dict]) -> list[dict]:
    return [{**row, "is_synthetic": False} for row in rows]


def test_no_range_until_twenty_real_out_of_sample_errors():
    noisy = lambda i, w: 0.7 + 0.1 * np.sin(i)  # noqa: E731
    target = upcoming(is_synthetic=False)
    at_22 = model.forecast(target, real(history(22, rate=noisy)))  # 19 out-of-sample errors
    at_23 = model.forecast(target, real(history(23, rate=noisy)))  # 20
    assert at_22["training"]["source"] == "own_real"
    assert at_22["validation"]["outOfSampleEvents"] == 19 and at_22["range"] is None
    assert at_23["validation"]["outOfSampleEvents"] == 20
    assert at_23["range"]["level"] == 0.8
    assert at_23["range"]["low"] <= at_23["expectedAttendance"] <= at_23["range"]["high"]


def test_synthetic_events_never_get_a_range_from_synthetic_errors():
    noisy = lambda i, w: 0.7 + 0.1 * np.sin(i)  # noqa: E731
    result = model.forecast(upcoming(), history(25, rate=noisy))  # synthetic target and history
    assert result["training"]["source"] == "own_synthetic"
    assert result["validation"]["outOfSampleEvents"] == 22
    assert result["range"] is None
    assert "range_unavailable" in result["warnings"]


def test_validation_uses_only_earlier_events():
    rows = history(18, rate=lambda i, w: 0.5 + 0.02 * i)
    full, _ = usable_history(to_frame(rows))
    prefix, _ = usable_history(to_frame(rows[:12]))
    # Errors for events 4..12 are identical whether or not later events exist.
    assert model.time_ordered_validation(prefix).rate_errors == pytest.approx(
        model.time_ordered_validation(full).rate_errors[:9]
    )
    # Input order does not matter: events are ordered by start time.
    shuffled, _ = usable_history(to_frame(list(reversed(rows))))
    assert model.time_ordered_validation(shuffled).rate_errors == pytest.approx(
        model.time_ordered_validation(full).rate_errors
    )


def test_excluded_events_are_reported_and_ignored():
    rows = history(3) + [
        snapshot(status="cancelled"),
        snapshot(check_ins=0, scan_attempts=0, attended=0),  # scanning not used
        snapshot(paid=0, free=0, complimentary=0, attended=0, check_ins=0, scan_attempts=0),
    ]
    result = model.forecast(upcoming(), rows)
    assert result["training"]["events"] == 3
    assert result["training"]["excluded"] == {
        "cancelled": 1,
        "no_check_in_data": 1,
        "no_tickets_at_start": 1,
    }


def test_scan_attempts_without_check_ins_count_as_genuine_zero_attendance():
    rows = history(3) + [snapshot(attended=0, check_ins=0, scan_attempts=4)]
    usable, excluded = usable_history(to_frame(rows))
    assert len(usable) == 4 and excluded == {}
    assert usable["rate"].min() == 0


def test_zero_sales_forecast_zero_with_a_note():
    target = upcoming(paid=0, free=0, complimentary=0)
    for rows in (history(0), history(5)):
        result = model.forecast(target, rows)
        assert result["expectedAttendance"] == 0
        assert "no_tickets_yet" in result["warnings"]


def test_forecasts_are_capped_at_valid_tickets_and_capacity():
    rows = history(5, rate=lambda i, w: 1.0)
    result = model.forecast(upcoming(paid=150, free=0, capacity=120), rows)
    assert result["expectedAttendance"] == 120


def test_show_up_rate_never_exceeds_one():
    frame = with_inputs(to_frame(history(5)))
    assert (frame["rate"] <= 1).all()


def test_rates_are_reported_as_estimates_with_no_show_complement():
    result = model.forecast(upcoming(), history(5))
    assert result["expectedRate"] + result["expectedNoShowRate"] == pytest.approx(1)
    assert isinstance(pd.Timestamp(NOW), pd.Timestamp)
