"""SYNTHETIC evaluation of the forecasting methods (Stage 13 check 2; evidence for Chapter 5).

SYNTHETIC evaluation — simulated data, not real-world performance. The generator's settings
are invented (see app/synthetic.py), and it uses the model's own inputs, so these results
show only that the code learns what the simulation contains.

1. Fallback model: trained on the 600-event training set (seed 20261114) and measured on the
   independent 200-event test set (seed 20261115), which is never used for training. It is
   compared with a constant-rate baseline (the training set's tickets-weighted show-up rate).
2. Method selection: time-ordered, event-level validation on a SYNTHETIC organiser history
   (40 events, seed 20261116), showing which method the D1/U1 rules choose.

Run from analytics/:  .venv/Scripts/python.exe -m app.evaluation
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd

from app import model, synthetic
from app.features import usable_history

HEADING = "SYNTHETIC evaluation — simulated data, not real-world performance"
HISTORY_SEED = 20261116
HISTORY_EVENTS = 40


def accuracy(predicted: np.ndarray, actual: np.ndarray) -> dict:
    """MAE, WAPE and bias on attendance counts."""
    error = predicted - actual
    return {
        "events": int(len(actual)),
        "mae": round(float(np.mean(np.abs(error))), 2),
        "wape": round(float(np.sum(np.abs(error)) / np.sum(actual)), 4),
        "bias": round(float(np.mean(error)), 2),
    }


def evaluate_fallback() -> dict:
    train, train_excluded = usable_history(synthetic.training_set())
    test, test_excluded = usable_history(synthetic.evaluation_set())
    fitted = model.fit_ridge(train)
    valid = test["valid"].to_numpy(dtype=float)
    actual = test["attended"].to_numpy(dtype=float)
    ridge_pred = np.minimum(np.round(model.predict_rates(fitted, test) * valid), valid)
    constant_pred = np.round(model.baseline_rate(train) * valid)
    return {
        "dataset": synthetic.DATASET_LABEL,
        "trainingSet": {
            "seed": synthetic.TRAIN_SEED,
            "events": len(train),
            "excluded": train_excluded,
        },
        "testSet": {"seed": synthetic.TEST_SEED, "events": len(test), "excluded": test_excluded},
        "fallbackRidge": accuracy(ridge_pred, actual),
        "constantRateBaseline": accuracy(constant_pred, actual),
    }


def evaluate_selection() -> dict:
    history, _ = usable_history(synthetic.generate_events(HISTORY_EVENTS, HISTORY_SEED))
    validation = model.time_ordered_validation(history)
    return {
        "dataset": synthetic.DATASET_LABEL,
        "history": {"seed": HISTORY_SEED, "usableEvents": len(history)},
        **validation.as_dict(),
        "outOfSampleErrors": len(validation.rate_errors),
        # Ranges come only from REAL history: never shown for synthetic events (finding A).
        "rangeShown": False,
    }


def report() -> dict:
    return {
        "heading": HEADING,
        "fallback": evaluate_fallback(),
        "methodSelection": evaluate_selection(),
    }


def combination_mix(frame: pd.DataFrame) -> dict[str, float]:
    return {k: round(v, 3) for k, v in frame["combination"].value_counts(normalize=True).items()}


if __name__ == "__main__":
    print(json.dumps(report(), indent=2, ensure_ascii=False))
