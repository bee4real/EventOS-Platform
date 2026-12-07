"""SYNTHETIC event histories for tests, the fallback model and its evaluation (AN-06, D6).

Everything here is SIMULATED. The settings below are invented assumptions chosen to produce
plausible, varied data; they are NOT measurements, published statistics or real outcomes
(approved for Stage 13 on 2026-11-14). Data is generated in memory with a fixed seed and is
never written to any database.

Generation, per event:
  1. Ticket-kind combination (one draw): paid only 40%, free only 25%, paid+free 15%,
     paid+complimentary 10%, free+complimentary 3%, paid+free+complimentary 7%.
     Complimentary-only events are not generated.
  2. Unrounded shares: p ~ Beta(4, 2) splits paid/free; c ~ Uniform(0.02, 0.15) is the
     complimentary share. Every share is positive and each combination's shares sum to 1.
  3. Valid tickets at the freeze point N ~ log-uniform(10, 800), rounded; separately, 2% of
     events have N = 0 (zero sales: an edge case excluded from training).
  4. Whole-ticket counts by the largest-remainder method (ties: paid, free, complimentary);
     any kind in the combination left at 0 takes one ticket from the largest kind.
  5. Show-up probability per ticket, on the log-odds scale:
       base: paid 0.85, free 0.55, complimentary 0.70
       + 0.20 if the event is on a weekend (Saturday or Sunday)
       - 0.15 if it is a weekday evening (start 17:00 or later)
       - 0.10 per unit of ln(N) above ln(median N) (median of log-uniform(10, 800) = sqrt(8000))
       + an unexplained event-level effect ~ Normal(0, 0.35)
     Attendance per kind ~ Binomial(count, probability).
  6. Every simulated event with tickets is treated as having used QR scanning (its scan
     attempts equal its valid tickets), so a simulated zero turnout is kept as genuine (D5).
  7. Start dates are consecutive weeks from 2024-01-01 (only to order events in time), with
     the weekday and hour consistent with the weekend and evening flags.

Limitation: the generator uses exactly the model's inputs plus noise, so the model's form is
correct by construction and SYNTHETIC accuracy will look better than real-world accuracy.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta

import numpy as np
import pandas as pd

DATASET_LABEL = "SYNTHETIC"
TRAIN_SEED = 20261114
TEST_SEED = 20261115
TRAIN_EVENTS = 600
TEST_EVENTS = 200

KINDS = ("paid", "free", "complimentary")
COMBINATIONS: tuple[tuple[tuple[str, ...], float], ...] = (
    (("paid",), 0.40),
    (("free",), 0.25),
    (("paid", "free"), 0.15),
    (("paid", "complimentary"), 0.10),
    (("free", "complimentary"), 0.03),
    (("paid", "free", "complimentary"), 0.07),
)
BASE_SHOW_UP = {"paid": 0.85, "free": 0.55, "complimentary": 0.70}
WEEKEND_EFFECT = 0.20
WEEKDAY_EVENING_EFFECT = -0.15
SIZE_EFFECT = -0.10
EVENT_EFFECT_SD = 0.35
WEEKEND_PROBABILITY = 0.45
EVENING_PROBABILITY = 0.55
ZERO_SALES_PROBABILITY = 0.02
MIN_TICKETS, MAX_TICKETS = 10, 800
MEDIAN_LOG_TICKETS = 0.5 * math.log(MIN_TICKETS * MAX_TICKETS)
COMP_SHARE_RANGE = (0.02, 0.15)
PAID_SPLIT_BETA = (4.0, 2.0)
FIRST_WEEK = datetime(2024, 1, 1, tzinfo=UTC)  # a Monday
NAIROBI_OFFSET = timedelta(hours=3)


def logit(p: float) -> float:
    return math.log(p / (1.0 - p))


def expit(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-x))


def unrounded_shares(kinds: tuple[str, ...], rng: np.random.Generator) -> dict[str, float]:
    """Positive shares for the kinds in the combination, summing to exactly 1."""
    shares = dict.fromkeys(KINDS, 0.0)
    comp = float(rng.uniform(*COMP_SHARE_RANGE)) if "complimentary" in kinds else 0.0
    rest = 1.0 - comp
    if "paid" in kinds and "free" in kinds:
        p = float(rng.beta(*PAID_SPLIT_BETA))
        shares["paid"], shares["free"] = rest * p, rest * (1.0 - p)
    elif "paid" in kinds:
        shares["paid"] = rest
    else:
        shares["free"] = rest
    shares["complimentary"] = comp
    return shares


def allocate_counts(total: int, kinds: tuple[str, ...], shares: dict[str, float]) -> dict[str, int]:
    """Whole tickets per kind: largest remainder, then at least one for each present kind."""
    exact = {kind: total * shares[kind] for kind in KINDS}
    counts = {kind: math.floor(exact[kind]) for kind in KINDS}
    leftover = total - sum(counts.values())
    by_remainder = sorted(KINDS, key=lambda k: (-(exact[k] - counts[k]), KINDS.index(k)))
    for kind in by_remainder[:leftover]:
        counts[kind] += 1
    for kind in kinds:
        if counts[kind] == 0:
            donor = max(kinds, key=lambda k: (counts[k], -KINDS.index(k)))
            counts[donor] -= 1
            counts[kind] += 1
    check_counts(total, kinds, counts)
    return counts


def check_counts(total: int, kinds: tuple[str, ...], counts: dict[str, int]) -> None:
    if sum(counts.values()) != total:
        raise ValueError("Ticket counts must add up to the event total")
    for kind in KINDS:
        present = kind in kinds
        if counts[kind] < 0 or (present and total > 0 and counts[kind] < 1):
            raise ValueError(f"Invalid {kind} count")
        if not present and counts[kind] != 0:
            raise ValueError(f"{kind} tickets in a combination without {kind}")


def show_up_probability(
    kind: str, weekend: bool, evening: bool, total: int, effect: float
) -> float:
    x = logit(BASE_SHOW_UP[kind]) + effect
    x += WEEKEND_EFFECT if weekend else 0.0
    x += WEEKDAY_EVENING_EFFECT if (evening and not weekend) else 0.0
    x += SIZE_EFFECT * (math.log(total) - MEDIAN_LOG_TICKETS)
    return expit(x)


def start_time(index: int, weekend: bool, evening: bool, rng: np.random.Generator) -> datetime:
    """A start in week `index`, on a matching weekday, at a matching Nairobi hour (as UTC)."""
    day = int(rng.integers(5, 7)) if weekend else int(rng.integers(0, 5))
    hour = int(rng.integers(17, 22)) if evening else int(rng.integers(9, 17))
    local = FIRST_WEEK + timedelta(weeks=index, days=day, hours=hour)
    return local - NAIROBI_OFFSET


def generate_events(count: int, seed: int) -> pd.DataFrame:
    """`count` SYNTHETIC events, in the same columns the model uses for real history."""
    rng = np.random.default_rng(seed)
    names = [kinds for kinds, _ in COMBINATIONS]
    weights = np.array([w for _, w in COMBINATIONS])
    rows = []
    for index in range(count):
        kinds = names[int(rng.choice(len(names), p=weights))]
        weekend = bool(rng.random() < WEEKEND_PROBABILITY)
        evening = bool(rng.random() < EVENING_PROBABILITY)
        if rng.random() < ZERO_SALES_PROBABILITY:
            total = 0
        else:
            total = int(round(math.exp(rng.uniform(math.log(MIN_TICKETS), math.log(MAX_TICKETS)))))
        shares = unrounded_shares(kinds, rng)
        counts = allocate_counts(total, kinds, shares) if total else dict.fromkeys(KINDS, 0)
        effect = float(rng.normal(0.0, EVENT_EFFECT_SD))
        attended = 0
        for kind in KINDS:
            if counts[kind]:
                p = show_up_probability(kind, weekend, evening, total, effect)
                attended += int(rng.binomial(counts[kind], p))
        starts_at = start_time(index, weekend, evening, rng)
        rows.append(
            {
                "event_id": f"synthetic-{seed}-{index:04d}",
                "status": "completed",
                "starts_at": starts_at,
                "capacity": max(total, 1),
                "is_synthetic": True,
                "weekend": weekend,
                "evening": evening,
                "combination": "+".join(kinds),
                "paid": counts["paid"],
                "free": counts["free"],
                "complimentary": counts["complimentary"],
                "valid": total,
                "attended": attended,
                "check_ins": attended,
                # Simulated events with tickets used scanning (so an event where nobody came
                # is a genuine zero, not "no check-in data"; D5).
                "scan_attempts": total,
            }
        )
    frame = pd.DataFrame(rows)
    frame.attrs["dataset"] = DATASET_LABEL
    frame.attrs["seed"] = seed
    return frame


def training_set() -> pd.DataFrame:
    """The fallback model's training data. The test set is never produced here."""
    return generate_events(TRAIN_EVENTS, TRAIN_SEED)


def evaluation_set() -> pd.DataFrame:
    """The independent evaluation data (a different seed); never used for training."""
    return generate_events(TEST_EVENTS, TEST_SEED)
