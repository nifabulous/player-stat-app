"""Chronological P1 ablations for the NBA Over 3PM specialist.

Evaluates:
1. Streak filter strategies (pure, exclude_hot, cold_only, volume_surge) on identical
   chronological player-games.
2. Shooting-accuracy prior strengths (prior_attempts grid) on identical chronological
   player-games.
"""

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

from ml.three_pm_specialist import (
    DEFAULT_OVERDISPERSION_PHI,
    DEFAULT_PRIOR_ATTEMPTS,
    _advance_history,
    _clamp,
    _expected_calibration_error,
    _row_available_at,
    load_nba_three_pm_logs,
    opponent_tpa_factor,
    predict_three_pm,
)

DEFAULT_LINES: tuple[float, ...] = (0.5, 1.5, 2.5, 3.5)


def _metrics(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    if not pairs:
        return {"count": 0, "logLoss": None, "brier": None, "ece": None}
    eps = 1e-12
    n = len(pairs)
    ll = sum(-(y * math.log(_clamp(p, eps, 1.0 - eps)) + (1.0 - y) * math.log(_clamp(1.0 - p, eps, 1.0 - eps))) for y, p in pairs) / n
    br = sum((p - y) ** 2 for y, p in pairs) / n
    ece = _expected_calibration_error(pairs)
    return {"count": n, "logLoss": round(ll, 6), "brier": round(br, 6), "ece": round(ece, 6)}


def _iter_chronological_snapshots(logs: list[dict[str, Any]], *, warmup_days: int = 3):
    by_day: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in logs:
        by_day[row["game_day"]].append(row)
    days = sorted(by_day)
    if len(days) <= warmup_days:
        return
    pending_logs = sorted(logs, key=lambda r: (_row_available_at(r), r["game_id"], r["player_id"]))
    pending_idx = 0
    ready_buffer: list[dict[str, Any]] = []
    player_hist: dict[str, list[dict[str, Any]]] = defaultdict(list)
    team_allowed_tpa: dict[str, float] = defaultdict(float)
    team_allowed_games: dict[str, int] = defaultdict(int)
    seen_team_games: set[tuple[str, str]] = set()
    league_tpa = 0.0
    league_tpm = 0.0
    league_min = 0.0
    league_player_games = 0

    for day_idx, day in enumerate(days):
        cutoff_ts = f"{day}T00:00:00Z"
        pending_idx, ready_buffer, dtpa, dtpm, dmin, dn = _advance_history(
            day, pending_logs, pending_idx, ready_buffer,
            player_hist, team_allowed_tpa, team_allowed_games, seen_team_games, cutoff_ts,
        )
        league_tpa += dtpa
        league_tpm += dtpm
        league_min += dmin
        league_player_games += dn
        if day_idx < warmup_days or league_tpa <= 0.0 or league_min <= 0.0:
            continue
        league_tpp = league_tpm / league_tpa
        league_tpa_per_min = league_tpa / league_min
        league_minutes = league_min / max(1, league_player_games)
        league_team_tpa = league_tpa / max(1, len(seen_team_games))
        for row in by_day[day]:
            hist = player_hist.get(row["player_id"])
            if not hist:
                continue
            opp_factor = opponent_tpa_factor(
                team_allowed_tpa.get(row["opp_team_id"], 0.0),
                team_allowed_games.get(row["opp_team_id"], 0),
                league_team_tpa,
            )
            yield row, hist, league_tpp, league_tpa_per_min, league_minutes, opp_factor


def evaluate_streak_strategies(
    logs: list[dict[str, Any]],
    *,
    warmup_days: int = 3,
    lines: tuple[float, ...] = DEFAULT_LINES,
    prior_attempts: float = DEFAULT_PRIOR_ATTEMPTS,
    phi: float = DEFAULT_OVERDISPERSION_PHI,
) -> dict[str, Any]:
    """Compare pure vs hot-exclusion vs cold-only vs volume-surge strategies."""
    strategies: dict[str, list[tuple[float, float]]] = {
        "pure": [],
        "exclude_hot": [],
        "cold_only": [],
        "volume_surge": [],
    }
    pg_counts: dict[str, int] = {k: 0 for k in strategies}

    for row, hist, league_tpp, league_tpa_per_min, league_minutes, opp_factor in _iter_chronological_snapshots(logs, warmup_days=warmup_days):
        pred = predict_three_pm(
            hist,
            league_tpp=league_tpp,
            league_tpa_per_min=league_tpa_per_min,
            league_minutes=league_minutes,
            opp_factor=opp_factor,
            line=1.5,
            prior_attempts=prior_attempts,
            phi=phi,
        )
        codes = set(pred["reasonCodes"])
        active_strats = ["pure"]
        if "HOT_STREAK_REGRESSION_RISK" not in codes:
            active_strats.append("exclude_hot")
        if "BUY_LOW_COLD_STREAK" in codes:
            active_strats.append("cold_only")
        if "VOLUME_SURGE" in codes:
            active_strats.append("volume_surge")
        for strat in active_strats:
            pg_counts[strat] += 1
        for line in lines:
            p = predict_three_pm(
                hist,
                league_tpp=league_tpp,
                league_tpa_per_min=league_tpa_per_min,
                league_minutes=league_minutes,
                opp_factor=opp_factor,
                line=line,
                prior_attempts=prior_attempts,
                phi=phi,
            )["overProbability"]
            y = 1.0 if row["tpm"] > line else 0.0
            for strat in active_strats:
                strategies[strat].append((y, p))

    return {
        strat: {"playerGames": pg_counts[strat], **_metrics(pairs)}
        for strat, pairs in strategies.items()
    }


def evaluate_prior_attempts_grid(
    logs: list[dict[str, Any]],
    *,
    warmup_days: int = 3,
    lines: tuple[float, ...] = DEFAULT_LINES,
    priors: tuple[float, ...] = (50.0, 100.0, 150.0, 250.0, 400.0),
    phi: float = DEFAULT_OVERDISPERSION_PHI,
) -> list[dict[str, Any]]:
    """Sweep Beta-Binomial shooting accuracy prior_attempts on chronological games."""
    buckets: dict[float, list[tuple[float, float]]] = {p: [] for p in priors}
    for row, hist, league_tpp, league_tpa_per_min, league_minutes, opp_factor in _iter_chronological_snapshots(logs, warmup_days=warmup_days):
        for prior in priors:
            for line in lines:
                prob = predict_three_pm(
                    hist,
                    league_tpp=league_tpp,
                    league_tpa_per_min=league_tpa_per_min,
                    league_minutes=league_minutes,
                    opp_factor=opp_factor,
                    line=line,
                    prior_attempts=prior,
                    phi=phi,
                )["overProbability"]
                y = 1.0 if row["tpm"] > line else 0.0
                buckets[prior].append((y, prob))
    return [{"priorAttempts": prior, **_metrics(buckets[prior])} for prior in priors]


def main() -> int:
    parser = argparse.ArgumentParser(description="Run P1 streak and prior ablations for the 3PM specialist.")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--warmup-days", type=int, default=20)
    args = parser.parse_args()
    logs = load_nba_three_pm_logs(Path(args.db))
    result = {
        "logsCount": len(logs),
        "streakStrategies": evaluate_streak_strategies(logs, warmup_days=args.warmup_days),
        "priorAttemptsGrid": evaluate_prior_attempts_grid(logs, warmup_days=args.warmup_days),
    }
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
