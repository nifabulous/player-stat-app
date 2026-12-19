"""Closing-line test for football forecasts.

Asks whether the market moves toward the model between the price the forecast saw and the closing price. Reads the
JSON lines written by server/football-stacking-export.js, whose rows carry closeOver and closeUnder. No outcomes are
used, so it answers sooner than the stacking test, but it is exploratory evidence only, never a release gate.

For each line, with prices de-vigged by the power method:

    d = logit(p_model) - logit(p_open)      how far the model disagrees with the price it saw
    m = logit(p_close) - logit(p_open)      how far the market moved by the close

The slope of m on d (with an intercept for general drift) is positive when the market moves toward the model.
Standard errors are clustered by match. Closing-line value of the side the model favours is the expected return of
taking the opening price at the de-vigged closing probability; it includes the margin. favouredSideProbabilityMove is
the margin-free version: how far that side's fair probability moved by the close.

    python3 ml/football_closing_line.py --input rows.jsonl [--out report.json]
"""

import argparse
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ml.market_stacking import PRIMARY_DEVIG, devig, logit  # noqa: E402

KEY = ("event", "entity", "market", "source", "product", "line")
MIN_LINES = 30
# Standard errors cluster by match, and cluster-robust errors are unreliable with few clusters, so a group needs
# at least this many independent matches before a slope is reported.
MIN_MATCHES = 20


def finite(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def usable(rows):
    """One row per line: the earliest forecast that has both an opening and a closing price."""
    chosen, counts = {}, defaultdict(int)
    for row in rows:
        if "skip" in row:
            counts["skipped"] += 1
            continue
        prices = [row.get(k) for k in ("over", "under", "closeOver", "closeUnder")]
        if not all(finite(p) and p > 1 for p in prices) or not finite(row.get("raw")) or not 0 < row["raw"] < 1:
            counts["noClosingPrice"] += 1
            continue
        key = tuple(row.get(k) for k in KEY)
        if key in chosen:
            counts["repeated"] += 1
            if chosen[key]["generated"] <= row["generated"]:
                continue
        chosen[key] = row
    counts["lines"] = len(chosen)
    return list(chosen.values()), dict(counts)


def clustered_ols(x, y, clusters):
    """Slope and intercept of y on x with match-clustered (CR1) standard errors."""
    X = np.column_stack([np.ones_like(x), x])
    xtx_inv = np.linalg.inv(X.T @ X)
    beta = xtx_inv @ X.T @ y
    resid = y - X @ beta
    groups = defaultdict(list)
    for i, c in enumerate(clusters):
        groups[c].append(i)
    g = len(groups)
    meat = np.zeros((2, 2))
    for idx in groups.values():
        s = X[idx].T @ resid[idx]
        meat += np.outer(s, s)
    n, k = X.shape
    scale = (g / (g - 1)) * ((n - 1) / (n - k)) if g > 1 and n > k else float("nan")
    cov = xtx_inv @ meat @ xtx_inv * scale
    return beta, np.sqrt(np.clip(np.diag(cov), 0, None)), g


def clustered_mean(values, clusters):
    groups = defaultdict(list)
    for v, c in zip(values, clusters):
        groups[c].append(v)
    totals = np.array([sum(v) for v in groups.values()])
    n, g = len(values), len(groups)
    mean = float(np.mean(values))
    if g < 2:
        return mean, None
    se = math.sqrt(g / (g - 1) * np.sum((totals - np.array([len(v) for v in groups.values()]) * mean) ** 2)) / n
    return mean, se


def analyse(rows):
    matches = len({r["event"] for r in rows})
    if len(rows) < MIN_LINES:
        return dict(lines=len(rows), matches=matches, status="too-few-lines", minimum=MIN_LINES)
    if matches < MIN_MATCHES:
        return dict(lines=len(rows), matches=matches, status="too-few-matches", minimum=MIN_MATCHES)
    over, under = np.array([r["over"] for r in rows]), np.array([r["under"] for r in rows])
    close_over, close_under = np.array([r["closeOver"] for r in rows]), np.array([r["closeUnder"] for r in rows])
    p_open = devig(over, under, PRIMARY_DEVIG)
    p_close = devig(close_over, close_under, PRIMARY_DEVIG)
    p_model = np.array([r["raw"] for r in rows])
    d = logit(p_model) - logit(p_open)
    m = logit(p_close) - logit(p_open)
    clusters = [r["event"] for r in rows]
    # Without variation in the disagreement there is no slope to estimate (for example a model equal to the market).
    if float(np.var(d)) < 1e-12:
        return dict(lines=len(rows), matches=matches, status="no-disagreement")
    beta, se, groups = clustered_ols(d, m, clusters)
    moved = m != 0
    toward = float(np.mean(np.sign(d[moved]) == np.sign(m[moved]))) if moved.any() else None
    # The side the model prefers at the opening price, valued at the de-vigged closing probability.
    # A line where the model agrees with the price favours neither side and is left out.
    favour_over = p_model > p_open
    sided = p_model != p_open
    side_clusters = [c for c, keep in zip(clusters, sided) if keep]
    clv = (np.where(favour_over, p_close * over, (1 - p_close) * under) - 1)[sided]
    clv_mean, clv_se = clustered_mean(clv.tolist(), side_clusters) if sided.any() else (None, None)
    # The same, free of the bookmaker's margin: how far the favoured side's fair probability moved by the close.
    shift = np.where(favour_over, p_close - p_open, p_open - p_close)[sided]
    shift_mean, shift_se = clustered_mean(shift.tolist(), side_clusters) if sided.any() else (None, None)
    return {key: (value if not isinstance(value, float) or math.isfinite(value) else None) for key, value in dict(
        lines=len(rows), matches=groups, status="ok",
        slope=float(beta[1]), slopeSE=float(se[1]), slopeT=float(beta[1] / se[1]) if se[1] > 0 else None,
        drift=float(beta[0]), movedShare=float(np.mean(moved)), towardModelShare=toward,
        favouredSideCLV=clv_mean, favouredSideCLVSE=clv_se,
        favouredSideProbabilityMove=shift_mean, favouredSideProbabilityMoveSE=shift_se,
        meanAbsDisagreement=float(np.mean(np.abs(d))), meanAbsMove=float(np.mean(np.abs(m))),
    ).items()}


def report(rows):
    data, counts = usable(rows)
    by_market = defaultdict(list)
    for row in data:
        by_market[row["market"]].append(row)
    return dict(
        devig=PRIMARY_DEVIG, counts=counts, evidence="exploratory",
        pooled=analyse(data),
        markets={market: analyse(group) for market, group in sorted(by_market.items())},
    )


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input", type=Path, required=True, help="JSON lines from server/football-stacking-export.js")
    parser.add_argument("--out", type=Path, help="Write the JSON report to this new file instead of stdout")
    args = parser.parse_args(argv)
    with args.input.open() as file:
        rows = [json.loads(line) for line in file if line.strip()]
    text = json.dumps(report(rows), indent=2, allow_nan=False)
    if args.out:
        with args.out.open("x") as file:
            file.write(text + "\n")
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
