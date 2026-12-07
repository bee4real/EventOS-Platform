"""SYNTHETIC generator: valid shares and counts, coverage, fixed seeds, separate sets (D6)."""

from __future__ import annotations

import math

import numpy as np
import pytest

from app import model, synthetic
from app.synthetic import COMBINATIONS, KINDS, allocate_counts, unrounded_shares


@pytest.fixture(scope="module")
def train():
    return synthetic.training_set()


@pytest.fixture(scope="module")
def evaluation():
    return synthetic.evaluation_set()


@pytest.mark.parametrize("kinds", [kinds for kinds, _ in COMBINATIONS])
def test_unrounded_shares_are_positive_and_sum_to_one(kinds):
    rng = np.random.default_rng(1)
    for _ in range(500):
        shares = unrounded_shares(kinds, rng)
        assert math.isclose(sum(shares.values()), 1.0, abs_tol=1e-12)
        for kind in KINDS:
            assert (shares[kind] > 0) == (kind in kinds)


@pytest.mark.parametrize("kinds", [kinds for kinds, _ in COMBINATIONS])
@pytest.mark.parametrize("total", [10, 11, 37, 800])
def test_counts_are_whole_add_up_and_include_every_kind_present(kinds, total):
    rng = np.random.default_rng(total)
    for _ in range(200):
        counts = allocate_counts(total, kinds, unrounded_shares(kinds, rng))
        assert sum(counts.values()) == total
        for kind in KINDS:
            assert isinstance(counts[kind], int) and counts[kind] >= 0
            assert (counts[kind] >= 1) == (kind in kinds)


def test_a_tiny_complimentary_share_still_gets_one_ticket():
    counts = allocate_counts(
        10, ("paid", "complimentary"), {"paid": 0.98, "free": 0.0, "complimentary": 0.02}
    )
    assert counts == {"paid": 9, "free": 0, "complimentary": 1}


@pytest.mark.parametrize("which", ["train", "evaluation"])
def test_every_event_is_consistent(which, request):
    frame = request.getfixturevalue(which)
    assert frame.attrs["dataset"] == "SYNTHETIC"
    assert frame["is_synthetic"].all()
    assert (frame["paid"] + frame["free"] + frame["complimentary"] == frame["valid"]).all()
    assert (frame["attended"] <= frame["valid"]).all()
    assert (frame["attended"] >= 0).all()
    with_tickets = frame[frame["valid"] > 0]
    shares = (
        with_tickets[["paid", "free", "complimentary"]].div(with_tickets["valid"], axis=0)
    ).sum(axis=1)
    assert np.allclose(shares, 1.0, atol=1e-12)
    # Weekday and hour agree with the flags (Nairobi = UTC+3).
    local = frame["starts_at"].dt.tz_convert("Africa/Nairobi")
    assert ((local.dt.day_of_week >= 5) == frame["weekend"]).all()
    assert ((local.dt.hour >= 17) == frame["evening"]).all()
    assert frame["starts_at"].is_monotonic_increasing


@pytest.mark.parametrize("which", ["train", "evaluation"])
def test_all_six_combinations_appear_near_their_targets(which, request):
    frame = request.getfixturevalue(which)
    mix = frame["combination"].value_counts(normalize=True)
    for kinds, target in COMBINATIONS:
        name = "+".join(kinds)
        assert name in mix.index
        assert abs(mix[name] - target) <= 0.05, name


def test_fixed_seeds_reproduce_exactly(train):
    again = synthetic.training_set()
    assert train.equals(again)


def test_training_and_evaluation_sets_are_separate(train, evaluation):
    assert synthetic.TRAIN_SEED != synthetic.TEST_SEED
    assert len(train) == 600 and len(evaluation) == 200
    assert not set(train["event_id"]) & set(evaluation["event_id"])
    assert not train[["valid", "attended"]].head(200).equals(evaluation[["valid", "attended"]])


def test_the_fallback_never_sees_the_evaluation_set(monkeypatch):
    def forbidden():
        raise AssertionError("the evaluation set must never be used for training")

    monkeypatch.setattr(synthetic, "evaluation_set", forbidden)
    model.fallback_model.cache_clear()
    try:
        assert model.fallback_model() is not None
    finally:
        model.fallback_model.cache_clear()


def test_zero_sales_events_exist_and_have_no_tickets(train):
    zero = train[train["valid"] == 0]
    assert 0 < len(zero) < 40
    assert (zero[["paid", "free", "complimentary", "attended"]] == 0).all().all()
