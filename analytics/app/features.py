"""Model inputs from event snapshots (Stage 13; approved timestamp reconstruction).

Each snapshot describes one event AS AT ITS FREEZE POINT: the earlier of its start time and
its first successful check-in. Only data knowable at that point is used:
  - valid tickets = issued before the freeze point and not cancelled before it;
  - attended = those tickets that were ever checked in.
Tickets issued after the freeze point (for example complimentary tickets at the door) are
ignored in both, so a show-up rate can never exceed 100%.

Post-freeze cancellation: a ticket valid at the freeze point counts in the forecast's base
even if it is cancelled later. It cannot be checked in, so it counts as not attending. The
forecast could not have known about the cancellation.

Price is not used (it can change after sales and has no history), and capacity is only a cap
applied when a forecast is made, never a model input.
"""

from __future__ import annotations

from collections import Counter

import numpy as np
import pandas as pd

FEATURES = ("share_free", "share_complimentary", "weekend", "evening", "log_valid")
FEATURE_LABELS = {
    "share_free": "Share of free tickets",
    "share_complimentary": "Share of complimentary tickets",
    "weekend": "Weekend event",
    "evening": "Evening start",
    "log_valid": "Event size (tickets)",
}
COLUMNS = (
    "event_id",
    "status",
    "starts_at",
    "capacity",
    "is_synthetic",
    "weekend",
    "evening",
    "paid",
    "free",
    "complimentary",
    "valid",
    "attended",
    "check_ins",
    "scan_attempts",
)


def to_frame(snapshots: list[dict]) -> pd.DataFrame:
    """Snapshot rows (from the database or the synthetic generator) as a typed frame."""
    frame = pd.DataFrame(list(snapshots), columns=list(COLUMNS))
    for column in ("capacity", "paid", "free", "complimentary", "valid", "attended"):
        frame[column] = frame[column].astype("int64")
    for column in ("check_ins", "scan_attempts"):
        frame[column] = frame[column].astype("int64")
    for column in ("weekend", "evening", "is_synthetic"):
        frame[column] = frame[column].astype(bool)
    frame["starts_at"] = pd.to_datetime(frame["starts_at"], utc=True)
    return frame


def with_inputs(frame: pd.DataFrame) -> pd.DataFrame:
    """Adds the model inputs and the show-up rate. Undefined for events with no tickets."""
    out = frame.copy()
    valid = out["valid"].where(out["valid"] > 0)
    out["share_free"] = out["free"] / valid
    out["share_complimentary"] = out["complimentary"] / valid
    out["log_valid"] = np.log(valid)
    out["rate"] = out["attended"] / valid
    return out


def usable_history(frame: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, int]]:
    """Completed events the model may learn from, and how many were excluded and why.

    Excluded (Stage 13 D5): not completed (cancelled or otherwise); no valid tickets at the
    freeze point (no show-up rate); no check-in data at all (zero check-ins AND zero scan
    attempts: scanning probably was not used). Events with scan attempts but no check-ins are kept
    as possible genuine zero-attendance results.
    """
    reasons: Counter[str] = Counter()
    keep = []
    for row in frame.itertuples(index=False):
        if row.status != "completed":
            reasons["cancelled" if row.status == "cancelled" else "not_completed"] += 1
        elif row.valid == 0:
            reasons["no_tickets_at_start"] += 1
        elif row.check_ins == 0 and row.scan_attempts == 0:
            reasons["no_check_in_data"] += 1
        else:
            keep.append(row.event_id)
    usable = with_inputs(frame[frame["event_id"].isin(keep)])
    usable = usable.sort_values(["starts_at", "event_id"]).reset_index(drop=True)
    return usable, dict(reasons)


def input_matrix(frame: pd.DataFrame) -> np.ndarray:
    return frame.loc[:, list(FEATURES)].astype(float).to_numpy()
