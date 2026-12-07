"""Attendance forecasting (Stage 13; AN-01, AN-05; decisions D1, D2, U1, U2).

The model predicts the SHOW-UP RATE (checked in / valid tickets); expected attendance is that
rate times the event's valid tickets now, capped at its valid tickets and capacity.

Method by usable history (the organiser's own completed events, same real/synthetic flag):
  - fewer than 3 events: the fallback, a Ridge regression trained on 600 SYNTHETIC events
    ("Indicative estimate — based on simulated data, not your event history");
  - 3 to 19 events: the historical-rate baseline (tickets-weighted average show-up rate);
  - 20 or more: Ridge regression is eligible, and is used only if time-ordered, event-level
    validation shows its mean absolute error is at least 5% lower than the baseline's on the
    same events.
Validation: each event is predicted only from events that started before it (from the 4th
event on). An 80% range (10th-90th percentile of the out-of-sample show-up-rate errors) is
given only for REAL events, when at least 20 such real-history errors exist; never for
synthetic events (their history is synthetic) and never for the fallback.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.pipeline import Pipeline, make_pipeline
from sklearn.preprocessing import StandardScaler

from app import synthetic
from app.features import (
    FEATURE_LABELS,
    FEATURES,
    input_matrix,
    to_frame,
    usable_history,
    with_inputs,
)

MIN_HISTORY = 3
RIDGE_MIN_HISTORY = 20
RIDGE_MIN_IMPROVEMENT = 0.05
MIN_RANGE_ERRORS = 20
RANGE_QUANTILES = (0.10, 0.90)
RIDGE_ALPHA = 1.0
MODEL_VERSIONS = {
    "baseline": "baseline-rate-v1",
    "ridge": "ridge-v1",
    "synthetic_prior": "prior-synthetic-v1",
}


def baseline_rate(history: pd.DataFrame) -> float:
    """Tickets-weighted historical show-up rate."""
    return float(history["attended"].sum() / history["valid"].sum())


def fit_ridge(history: pd.DataFrame) -> Pipeline:
    model = make_pipeline(StandardScaler(), Ridge(alpha=RIDGE_ALPHA))
    model.fit(
        input_matrix(history),
        history["rate"].to_numpy(dtype=float),
        ridge__sample_weight=history["valid"].to_numpy(dtype=float),
    )
    return model


def predict_rates(model: Pipeline, frame: pd.DataFrame) -> np.ndarray:
    return np.clip(model.predict(input_matrix(frame)), 0.0, 1.0)


@dataclass
class Validation:
    events: int = 0  # out-of-sample events (time-ordered)
    baseline_mae: float | None = None
    ridge_mae: float | None = None
    chosen: str = "baseline"
    rate_errors: list[float] = field(default_factory=list)  # chosen method, actual - predicted

    def as_dict(self) -> dict:
        return {
            "scheme": "time_ordered_event_level",
            "outOfSampleEvents": self.events,
            "baselineMae": _round(self.baseline_mae),
            "ridgeMae": _round(self.ridge_mae),
            "ridgeRequiredImprovement": RIDGE_MIN_IMPROVEMENT,
            "chosen": self.chosen,
        }


def _round(value: float | None, digits: int = 4) -> float | None:
    return None if value is None else round(float(value), digits)


def ridge_wins(baseline_mae: float, ridge_mae: float) -> bool:
    """U1: Ridge is used only with a mean absolute error at least 5% lower than the baseline's
    on the same validation events. A baseline with zero error cannot be beaten by 5%."""
    return baseline_mae > 0 and ridge_mae <= (1.0 - RIDGE_MIN_IMPROVEMENT) * baseline_mae


def time_ordered_validation(history: pd.DataFrame) -> Validation:
    """Predict each event from earlier events only; compare baseline and (if eligible) Ridge."""
    ordered = history.sort_values(["starts_at", "event_id"]).reset_index(drop=True)
    ridge_eligible = len(ordered) >= RIDGE_MIN_HISTORY
    rows = []
    for i in range(MIN_HISTORY, len(ordered)):
        train, event = ordered.iloc[:i], ordered.iloc[[i]]
        actual_rate = float(event["rate"].iloc[0])
        valid = float(event["valid"].iloc[0])
        b_rate = baseline_rate(train)
        r_rate = float(predict_rates(fit_ridge(train), event)[0]) if ridge_eligible else None
        rows.append((valid, actual_rate, b_rate, r_rate))
    validation = Validation(events=len(rows))
    if not rows:
        return validation
    valid, actual, b_rate, r_rate = (np.array(col, dtype=float) for col in zip(*rows, strict=True))
    validation.baseline_mae = float(np.mean(np.abs(b_rate * valid - actual * valid)))
    if ridge_eligible:
        validation.ridge_mae = float(np.mean(np.abs(r_rate * valid - actual * valid)))
        if ridge_wins(validation.baseline_mae, validation.ridge_mae):
            validation.chosen = "ridge"
    chosen_rate = r_rate if validation.chosen == "ridge" else b_rate
    validation.rate_errors = list(actual - chosen_rate)
    return validation


@lru_cache(maxsize=1)
def fallback_model() -> Pipeline:
    """Ridge trained on the SYNTHETIC training set only (seed 20261114), rebuilt from code."""
    history, _ = usable_history(synthetic.training_set())
    return fit_ridge(history)


def contributions(model: Pipeline, target: pd.DataFrame) -> list[dict]:
    """Each input's effect on this event's predicted show-up rate (coefficient x scaled value)."""
    scaler: StandardScaler = model.named_steps["standardscaler"]
    ridge: Ridge = model.named_steps["ridge"]
    scaled = scaler.transform(input_matrix(target))[0]
    effects = [
        {"input": name, "label": FEATURE_LABELS[name], "effect": round(float(c * x), 4)}
        for name, c, x in zip(FEATURES, ridge.coef_, scaled, strict=True)
    ]
    return sorted(effects, key=lambda e: abs(e["effect"]), reverse=True)


def forecast(target_row: dict, history_rows: list[dict]) -> dict:
    """The forecast for one event. `target_row` is its snapshot now; `history_rows` are the
    snapshots of the training events chosen (and owned) by Express."""
    target = with_inputs(to_frame([target_row]))
    history, excluded = usable_history(to_frame(history_rows)) if history_rows else (None, {})
    synthetic_target = bool(target_row["is_synthetic"])
    events = 0 if history is None else len(history)
    valid_now = int(target["valid"].iloc[0])
    cap = min(valid_now, int(target["capacity"].iloc[0]))
    warnings: list[str] = []
    rate_range: tuple[float, float] | None = None
    validation = Validation()

    if events < MIN_HISTORY:
        method, source = "synthetic_prior", "synthetic_prior"
        model = fallback_model()
        warnings.append("insufficient_history")
        rate = float(predict_rates(model, target)[0]) if valid_now else None
        explanation = (
            {"kind": "regression", "effects": contributions(model, target)} if valid_now else None
        )
        training_events = synthetic.TRAIN_EVENTS
    else:
        source = "own_synthetic" if synthetic_target else "own_real"
        validation = time_ordered_validation(history)
        method = validation.chosen
        training_events = events
        if method == "ridge":
            model = fit_ridge(history)
            rate = float(predict_rates(model, target)[0]) if valid_now else None
            explanation = (
                {"kind": "regression", "effects": contributions(model, target)}
                if valid_now
                else None
            )
        else:
            rate = baseline_rate(history)
            explanation = {
                "kind": "historical_rate",
                "historicalRate": round(rate, 4),
                "events": events,
            }
        # A range only from REAL historical out-of-sample errors: never for synthetic events
        # (whose history is synthetic) and never for the fallback (Stage 13 audit, finding A).
        real_history = not synthetic_target
        if real_history and len(validation.rate_errors) >= MIN_RANGE_ERRORS and rate is not None:
            low_q, high_q = np.quantile(validation.rate_errors, RANGE_QUANTILES)
            rate_range = (min(max(rate + low_q, 0.0), 1.0), min(max(rate + high_q, 0.0), 1.0))
        else:
            warnings.append("range_unavailable")

    if valid_now == 0:
        warnings.append("no_tickets_yet")
    expected = 0 if rate is None else min(int(round(rate * valid_now)), cap)
    return {
        "modelVersion": MODEL_VERSIONS[method],
        "method": method,
        "training": {"source": source, "events": training_events, "excluded": excluded},
        "inputs": {
            "validTickets": valid_now,
            "paid": int(target["paid"].iloc[0]),
            "free": int(target["free"].iloc[0]),
            "complimentary": int(target["complimentary"].iloc[0]),
            "capacity": int(target["capacity"].iloc[0]),
            "weekend": bool(target["weekend"].iloc[0]),
            "evening": bool(target["evening"].iloc[0]),
        },
        "expectedAttendance": expected,
        "expectedRate": _round(rate),
        "expectedNoShowRate": _round(None if rate is None else 1.0 - rate),
        "range": None
        if rate_range is None
        else {
            "level": 0.8,
            "low": min(int(round(rate_range[0] * valid_now)), cap),
            "high": min(int(round(rate_range[1] * valid_now)), cap),
        },
        "validation": validation.as_dict(),
        "explanation": explanation,
        "warnings": warnings,
    }
