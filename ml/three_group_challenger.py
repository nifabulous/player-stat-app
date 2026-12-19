"""Shadow-only three-group basketball calibration challenger.

Fits two regularized coefficients per market group (shrunk toward market=1,
model=0) using raw probabilities and power de-vig, and evaluates them
chronologically out-of-sample. Never modifies production weights or outputs.
"""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import sqlite3

import numpy as np

from ml.market_stacking import (
    PRIMARY_DEVIG,
    PRIMARY_PROBABILITY,
    devig,
    eligible,
    logit,
    nba_rows,
)

MARKET_GROUPS = {
    "core_production": ("points", "rebounds", "assists"),
    "combined_production": ("pra", "pointsRebounds", "pointsAssists", "reboundsAssists", "stealsBlocks"),
    "count_based": ("threes", "steals", "blocks", "turnovers", "personalFouls"),
}

MARKET_TO_GROUP = {
    market: group
    for group, markets in MARKET_GROUPS.items()
    for market in markets
}


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -40.0, 40.0)))


def log_loss(y, p):
    p = np.clip(np.asarray(p, float), 1e-6, 1.0 - 1e-6)
    y = np.asarray(y, float)
    return float(-np.mean(y * np.log(p) + (1.0 - y) * np.log(1.0 - p)))


def fit_regularized_two_param(x_market, x_model, y, lam=10.0):
    """Fit logit(p) = a * x_market + b * x_model with L2 penalty toward (1, 0)."""
    if lam <= 0.0:
        raise ValueError("lam must be positive")
    X = np.column_stack([np.asarray(x_market, float), np.asarray(x_model, float)])
    y = np.asarray(y, float)
    prior = np.array([1.0, 0.0], float)
    beta = prior.copy()
    for _ in range(60):
        p = sigmoid(X @ beta)
        grad = X.T @ (p - y) + lam * (beta - prior)
        hess = X.T @ ((p * (1.0 - p))[:, None] * X) + lam * np.eye(2)
        delta = np.linalg.solve(hess, grad)
        beta -= delta
        if float(np.max(np.abs(delta))) < 1e-9:
            break
    return float(beta[0]), float(beta[1])


def fit_regularized_market_only(x_market, y, lam=10.0):
    """Fit logit(p) = a * x_market with L2 penalty toward a = 1."""
    if lam <= 0.0:
        raise ValueError("lam must be positive")
    xm = np.asarray(x_market, float)
    y = np.asarray(y, float)
    a = 1.0
    for _ in range(60):
        p = sigmoid(a * xm)
        grad = float(np.sum(xm * (p - y)) + lam * (a - 1.0))
        hess = float(np.sum((xm ** 2) * p * (1.0 - p)) + lam)
        delta = grad / hess
        a -= delta
        if abs(delta) < 1e-9:
            break
    return float(a)


def _evaluate_group(records, lam=10.0, min_days=30):
    records = [r for r in records if r["actual"] != r["line"]]
    if not records:
        return dict(
            count=0,
            days=0,
            forwardDays=0,
            logLossRawPowerMarket=None,
            logLossMarketOnly=None,
            logLossChallenger=None,
            finalCoefficients=dict(market=1.0, model=0.0, marketOnly=1.0),
            meetsMinDays=False,
            shadowOnly=True,
            promotionAllowed=False,
        )

    over = np.array([r["over"] for r in records], float)
    under = np.array([r["under"] for r in records], float)
    xm = logit(devig(over, under, PRIMARY_DEVIG))
    xr = logit(np.array([r["p"] for r in records], float))
    y = np.array([1.0 if r["actual"] > r["line"] else 0.0 for r in records], float)
    days = np.array([r["day"] for r in records])
    times = np.array([r["time"] for r in records], float)
    known = np.array([r["known"] for r in records], float)

    unique_days = sorted(set(days))
    oof_y, oof_raw_m, oof_m_only, oof_chal = [], [], [], []
    forward_days = 0
    for d in unique_days:
        test_mask = days == d
        first_gen = float(np.min(times[test_mask]))
        train_mask = (days < d) & (known < first_gen)
        if not np.any(train_mask):
            continue
        forward_days += 1
        a_only = fit_regularized_market_only(xm[train_mask], y[train_mask], lam=lam)
        a_ch, b_ch = fit_regularized_two_param(xm[train_mask], xr[train_mask], y[train_mask], lam=lam)
        oof_y.append(y[test_mask])
        oof_raw_m.append(sigmoid(xm[test_mask]))
        oof_m_only.append(sigmoid(a_only * xm[test_mask]))
        oof_chal.append(sigmoid(a_ch * xm[test_mask] + b_ch * xr[test_mask]))

    a_full = fit_regularized_market_only(xm, y, lam=lam)
    a_full_ch, b_full_ch = fit_regularized_two_param(xm, xr, y, lam=lam)

    if forward_days > 0:
        yy = np.concatenate(oof_y)
        ll_raw = round(log_loss(yy, np.concatenate(oof_raw_m)), 6)
        ll_only = round(log_loss(yy, np.concatenate(oof_m_only)), 6)
        ll_chal = round(log_loss(yy, np.concatenate(oof_chal)), 6)
    else:
        ll_raw = ll_only = ll_chal = None

    return dict(
        count=len(records),
        days=len(unique_days),
        forwardDays=forward_days,
        logLossRawPowerMarket=ll_raw,
        logLossMarketOnly=ll_only,
        logLossChallenger=ll_chal,
        finalCoefficients=dict(
            market=round(a_full_ch, 4),
            model=round(b_full_ch, 4),
            marketOnly=round(a_full, 4),
        ),
        meetsMinDays=bool(len(unique_days) >= min_days and forward_days >= 20),
        shadowOnly=True,
        promotionAllowed=False,
    )


def evaluate_three_groups(rows, lam=10.0, min_days=30):
    """Evaluate all three basketball market groups using raw probabilities and power de-vig."""
    recs, counts = eligible(rows, "basketball", PRIMARY_PROBABILITY)
    grouped = {name: [] for name in MARKET_GROUPS}
    unmapped = Counter()
    for r in recs:
        group = MARKET_TO_GROUP.get(r["market"])
        if group is None:
            unmapped[r["market"]] += 1
            continue
        grouped[group].append(r)

    return dict(
        primaryProbability=PRIMARY_PROBABILITY,
        primaryDevig=PRIMARY_DEVIG,
        lambdaPenalty=lam,
        shadowOnly=True,
        promotionAllowed=False,
        eligibility=dict(counts),
        unmappedMarkets=dict(unmapped),
        groups={
            name: _evaluate_group(group_recs, lam=lam, min_days=min_days)
            for name, group_recs in grouped.items()
        },
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=Path("data/app.db"))
    parser.add_argument("--input", type=Path, help="Optional frozen JSONL records")
    parser.add_argument("--lambda", dest="lam", type=float, default=10.0)
    args = parser.parse_args()
    if args.input:
        with args.input.open() as fh:
            rows = [json.loads(line) for line in fh if line.strip()]
    else:
        db = sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)
        db.row_factory = sqlite3.Row
        try:
            rows = list(nba_rows(db))
        finally:
            db.close()
    print(json.dumps(evaluate_three_groups(rows, lam=args.lam), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
