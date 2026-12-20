"""Shadow-only two-stage NBA Over 3PM specialist model.

Separates sticky 3-point attempt volume (3PA) from noisy shooting accuracy (3P%)
using Beta-Binomial Empirical Bayes shrinkage and a Negative Binomial discrete
count distribution. Trains and evaluates symmetrically across both Over and Under
outcomes, then filters to Over 3PM candidates for selection reporting.

Never modifies production weights, predictions, or recommendations.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import sqlite3
from typing import Any

from ml.market_stacking import devig


DEFAULT_PRIOR_ATTEMPTS = 250.0
DEFAULT_PRIOR_MINUTES = 180.0
DEFAULT_RATE_HALF_LIFE_GAMES = 12.0
DEFAULT_MIN_HALF_LIFE_GAMES = 10.0
DEFAULT_OPPONENT_PRIOR_GAMES = 20.0
DEFAULT_OPPONENT_FACTOR_MIN = 0.88
DEFAULT_OPPONENT_FACTOR_MAX = 1.12
DEFAULT_OVERDISPERSION_PHI = 0.12
DEFAULT_EVAL_LINES = (0.5, 1.5, 2.5, 3.5)


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _log_loss_binary(y: float, p: float) -> float:
    p_safe = _clamp(p, 1e-6, 1.0 - 1e-6)
    return -(y * math.log(p_safe) + (1.0 - y) * math.log(1.0 - p_safe))


def _brier_binary(y: float, p: float) -> float:
    return (p - y) ** 2


def poisson_prob_at_least(mean: float, k: int) -> float:
    """Compute P(X >= k) for X ~ Poisson(mean)."""
    if k <= 0:
        return 1.0
    if mean <= 0.0:
        return 0.0
    term = math.exp(-mean)
    cdf = term
    for i in range(1, k):
        term *= mean / i
        cdf += term
    return _clamp(1.0 - cdf, 0.0, 1.0)


def negbin_prob_at_least(mean: float, k: int, phi: float = DEFAULT_OVERDISPERSION_PHI) -> float:
    """Compute P(X >= k) for X ~ NegativeBinomial(mean, var = mean + phi * mean^2).

    Falls back to Poisson(mean) as phi -> 0.
    """
    if k <= 0:
        return 1.0
    if mean <= 0.0:
        return 0.0
    if phi <= 1e-9:
        return poisson_prob_at_least(mean, k)
    r = 1.0 / phi
    # Standard NB parameterization: p_fail = mean / (r + mean), p_succ = r / (r + mean)
    p_succ = r / (r + mean)
    p_fail = 1.0 - p_succ
    term = math.exp(r * math.log(p_succ))
    cdf = term
    for i in range(1, k):
        term *= ((r + i - 1.0) / i) * p_fail
        cdf += term
    return _clamp(1.0 - cdf, 0.0, 1.0)


def line_to_over_threshold(line: float) -> int:
    """Minimum integer 3PM required to win an Over bet on `line`."""
    # e.g. Over 2.5 -> need >= 3; Over 2.0 -> strictly over needs >= 3 (push at 2 excluded separately).
    return math.floor(line) + 1


def shrink_three_point_pct(
    prior_tpm: float,
    prior_tpa: float,
    league_tpp: float,
    prior_attempts: float = DEFAULT_PRIOR_ATTEMPTS,
) -> float:
    """Beta-Binomial Empirical Bayes shrinkage for 3P%."""
    base = _clamp(league_tpp, 0.05, 0.65)
    alpha0 = prior_attempts * base
    beta0 = prior_attempts * (1.0 - base)
    return _clamp((max(0.0, prior_tpm) + alpha0) / (max(0.0, prior_tpa) + alpha0 + beta0), 0.05, 0.65)


def weighted_rate(
    history: list[dict[str, float]],
    num_key: str,
    den_key: str,
    half_life_games: float,
    league_rate: float,
    prior_den: float,
) -> float:
    """Recency-decayed ratio estimator shrunk toward league average."""
    w_num = 0.0
    w_den = 0.0
    decay = math.log(2.0) / max(1.0, half_life_games)
    for idx, row in enumerate(reversed(history)):
        weight = math.exp(-decay * idx)
        w_num += weight * row[num_key]
        w_den += weight * row[den_key]
    return (w_num + prior_den * league_rate) / (w_den + prior_den)


def weighted_mean(history: list[dict[str, float]], key: str, half_life_games: float, fallback: float) -> float:
    if not history:
        return fallback
    total_w = 0.0
    total_v = 0.0
    decay = math.log(2.0) / max(1.0, half_life_games)
    for idx, row in enumerate(reversed(history)):
        weight = math.exp(-decay * idx)
        total_w += weight
        total_v += weight * row[key]
    return total_v / total_w if total_w > 0.0 else fallback


def opponent_tpa_factor(
    opp_allowed_tpa_sum: float,
    opp_games: int,
    league_team_tpa_per_game: float,
    prior_games: float = DEFAULT_OPPONENT_PRIOR_GAMES,
) -> float:
    """Shrunk multiplicative opponent 3PA allowance factor."""
    if league_team_tpa_per_game <= 0.0:
        return 1.0
    shrunk_allowed = (opp_allowed_tpa_sum + prior_games * league_team_tpa_per_game) / (opp_games + prior_games)
    raw_factor = shrunk_allowed / league_team_tpa_per_game
    return _clamp(raw_factor, DEFAULT_OPPONENT_FACTOR_MIN, DEFAULT_OPPONENT_FACTOR_MAX)


def predict_three_pm(
    player_history: list[dict[str, float]],
    *,
    league_tpp: float,
    league_tpa_per_min: float,
    league_minutes: float = 24.0,
    opp_factor: float = 1.0,
    projected_minutes: float | None = None,
    line: float = 1.5,
    prior_attempts: float = DEFAULT_PRIOR_ATTEMPTS,
    prior_minutes: float = DEFAULT_PRIOR_MINUTES,
    phi: float = DEFAULT_OVERDISPERSION_PHI,
) -> dict[str, Any]:
    """Predict discrete 3PM probabilities and interpretable reason codes."""
    games = len(player_history)
    if projected_minutes is not None and projected_minutes >= 0.0:
        exp_minutes = float(projected_minutes)
    elif games > 0:
        exp_minutes = weighted_mean(player_history, "minutes", DEFAULT_MIN_HALF_LIFE_GAMES, league_minutes)
    else:
        exp_minutes = league_minutes

    tpa_per_min = weighted_rate(
        player_history,
        "tpa",
        "minutes",
        DEFAULT_RATE_HALF_LIFE_GAMES,
        league_tpa_per_min,
        prior_minutes,
    )
    clamped_opp = _clamp(opp_factor, DEFAULT_OPPONENT_FACTOR_MIN, DEFAULT_OPPONENT_FACTOR_MAX)
    exp_tpa = max(0.0, exp_minutes * tpa_per_min * clamped_opp)

    total_tpa = sum(r["tpa"] for r in player_history)
    total_tpm = sum(r["tpm"] for r in player_history)
    exp_tpp = shrink_three_point_pct(total_tpm, total_tpa, league_tpp, prior_attempts=prior_attempts)
    exp_tpm = exp_tpa * exp_tpp

    threshold = line_to_over_threshold(line)
    p_over = negbin_prob_at_least(exp_tpm, threshold, phi=phi)
    is_integer = float(line).is_integer() and float(line) >= 0.0
    p_push = _clamp(negbin_prob_at_least(exp_tpm, int(line), phi=phi) - p_over, 0.0, 1.0) if is_integer else 0.0
    p_under = _clamp(1.0 - p_over - p_push, 0.0, 1.0)

    # Reason codes highlighting volume vs shooting luck
    reason_codes: list[str] = []
    if games < 10:
        reason_codes.append("LOW_SAMPLE_SIZE")
    l5 = player_history[-5:]
    l5_tpa = sum(r["tpa"] for r in l5)
    l5_tpm = sum(r["tpm"] for r in l5)
    l5_tpp = (l5_tpm / l5_tpa) if l5_tpa >= 10.0 else None
    if l5_tpp is not None:
        if l5_tpp <= exp_tpp - 0.10 and exp_tpa >= 3.5:
            reason_codes.append("BUY_LOW_COLD_STREAK")
        elif l5_tpp >= exp_tpp + 0.12:
            reason_codes.append("HOT_STREAK_REGRESSION_RISK")
    if l5 and games >= 8:
        l5_avg_tpa = l5_tpa / len(l5)
        season_avg_tpa = total_tpa / games
        if season_avg_tpa > 0.0 and l5_avg_tpa >= season_avg_tpa * 1.15 and l5_avg_tpa >= 4.0:
            reason_codes.append("VOLUME_SURGE")
    if clamped_opp >= 1.03:
        reason_codes.append("OPPONENT_3PA_ALLOWANCE")
    if exp_tpa < 2.0:
        reason_codes.append("LOW_VOLUME")

    return {
        "games": games,
        "expectedMinutes": round(exp_minutes, 2),
        "projectedTpaPerMin": round(tpa_per_min, 4),
        "opponentFactor": round(clamped_opp, 4),
        "expectedTpa": round(exp_tpa, 3),
        "expectedTpp": round(exp_tpp, 4),
        "expectedTpm": round(exp_tpm, 3),
        "line": float(line),
        "threshold": threshold,
        "overProbability": round(p_over, 6),
        "underProbability": round(p_under, 6),
        "pushProbability": round(p_push, 6),
        "l5Tpa": round(l5_tpa, 1),
        "l5Tpm": round(l5_tpm, 1),
        "l5Tpp": round(l5_tpp, 4) if l5_tpp is not None else None,
        "reasonCodes": reason_codes,
    }


def _expected_calibration_error(pairs: list[tuple[float, float]], bins: int = 10) -> float:
    if not pairs:
        return 0.0
    buckets: list[list[tuple[float, float]]] = [[] for _ in range(bins)]
    for y, p in pairs:
        idx = min(bins - 1, int(_clamp(p, 0.0, 1.0) * bins))
        buckets[idx].append((y, p))
    total = len(pairs)
    ece = 0.0
    for bucket in buckets:
        if not bucket:
            continue
        avg_y = sum(y for y, _ in bucket) / len(bucket)
        avg_p = sum(p for _, p in bucket) / len(bucket)
        ece += (len(bucket) / total) * abs(avg_y - avg_p)
    return ece


def load_nba_three_pm_logs(db_path: str | Path) -> list[dict[str, Any]]:
    """Load chronological played NBA player game logs with non-null tpa/tpm."""
    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute(
            """
            SELECT g.id AS game_id,
                   substr(g.scheduled_at, 1, 10) AS game_day,
                   g.scheduled_at AS scheduled_at,
                   g.home_team_id AS home_team_id,
                   g.away_team_id AS away_team_id,
                   g.updated_at AS game_updated_at,
                   pgl.player_id AS player_id,
                   pgl.team_id AS team_id,
                   pgl.minutes AS minutes,
                   pgl.updated_at AS line_updated_at,
                   CAST(json_extract(pgl.counts_json, '$.tpa') AS REAL) AS tpa,
                   CAST(json_extract(pgl.counts_json, '$.tpm') AS REAL) AS tpm
            FROM player_game_lines pgl
            JOIN games g ON g.id = pgl.game_id
            WHERE g.sport = 'basketball'
              AND g.league = 'NBA'
              AND g.status = 'final'
              AND pgl.played = 1
              AND pgl.minutes > 0
              AND json_extract(pgl.counts_json, '$.tpa') IS NOT NULL
              AND json_extract(pgl.counts_json, '$.tpm') IS NOT NULL
            ORDER BY g.scheduled_at ASC, g.id ASC, pgl.player_id ASC
            """
        ).fetchall()
    finally:
        con.close()
    logs: list[dict[str, Any]] = []
    for row in rows:
        tpa = float(row["tpa"])
        tpm = float(row["tpm"])
        minutes = float(row["minutes"])
        if not (math.isfinite(tpa) and math.isfinite(tpm) and math.isfinite(minutes) and minutes > 0 and tpa >= 0 and tpm >= 0):
            continue
        opp_team_id = row["away_team_id"] if row["team_id"] == row["home_team_id"] else row["home_team_id"]
        logs.append(
            {
                "game_id": row["game_id"],
                "game_day": row["game_day"],
                "scheduled_at": row["scheduled_at"],
                "game_updated_at": row["game_updated_at"],
                "line_updated_at": row["line_updated_at"],
                "player_id": row["player_id"],
                "team_id": row["team_id"],
                "opp_team_id": opp_team_id,
                "minutes": minutes,
                "tpa": tpa,
                "tpm": tpm,
            }
        )
    return logs


def _row_available_at(row: dict[str, Any]) -> str:
    base = str(row.get("scheduled_at") or f"{row['game_day']}T00:00:00Z")
    return max(base, str(row.get("game_updated_at") or ""), str(row.get("line_updated_at") or ""))


def _advance_history(day, pending_logs, pending_idx, ready_buffer, player_hist, team_allowed_tpa, team_allowed_games, seen_team_games, cutoff_ts=None):
    cutoff_ts = cutoff_ts or f"{day}T00:00:00Z"
    while pending_idx < len(pending_logs) and _row_available_at(pending_logs[pending_idx]) <= cutoff_ts:
        ready_buffer.append(pending_logs[pending_idx])
        pending_idx += 1
    still_waiting, add_tpa, add_tpm, add_min, add_games = [], 0.0, 0.0, 0.0, 0
    for lr in ready_buffer:
        if lr["game_day"] >= day:
            still_waiting.append(lr)
            continue
        player_hist[lr["player_id"]].append({"minutes": lr["minutes"], "tpa": lr["tpa"], "tpm": lr["tpm"]})
        add_tpa += lr["tpa"]
        add_tpm += lr["tpm"]
        add_min += lr["minutes"]
        team_allowed_tpa[lr["opp_team_id"]] += lr["tpa"]
        tg_key = (lr["game_id"], lr["opp_team_id"])
        if tg_key not in seen_team_games:
            seen_team_games.add(tg_key)
            team_allowed_games[lr["opp_team_id"]] += 1
            add_games += 1
    return pending_idx, still_waiting, add_tpa, add_tpm, add_min, add_games


def evaluate_three_pm_models(
    logs: list[dict[str, Any]],
    *,
    warmup_days: int = 20,
    eval_lines: tuple[float, ...] = DEFAULT_EVAL_LINES,
    prior_attempts: float = DEFAULT_PRIOR_ATTEMPTS,
    prior_minutes: float = DEFAULT_PRIOR_MINUTES,
    phi: float = DEFAULT_OVERDISPERSION_PHI,
) -> dict[str, Any]:
    """Chronological day-by-day out-of-sample evaluation (zero same-day leakage)."""
    by_day: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in logs:
        by_day[row["game_day"]].append(row)
    days = sorted(by_day.keys())

    player_hist: dict[str, list[dict[str, float]]] = defaultdict(list)
    team_allowed_tpa: dict[str, float] = defaultdict(float)
    team_allowed_games: dict[str, int] = defaultdict(int)
    league_tpa = 0.0
    league_tpm = 0.0
    league_min = 0.0
    league_games = 0  # team-game count

    day_team_tpa_by_day: dict[str, list[dict[str, Any]]] = by_day
    available_days = sorted(day_team_tpa_by_day.keys())

    models = ("two_stage_negbin", "season_poisson", "rolling_10_poisson")
    losses: dict[str, list[float]] = {m: [] for m in models}
    briers: dict[str, list[float]] = {m: [] for m in models}
    cal_pairs: dict[str, list[tuple[float, float]]] = {m: [] for m in models}
    by_line_loss: dict[str, dict[str, list[float]]] = {m: {str(l): [] for l in eval_lines} for m in models}

    pending_logs = sorted(logs, key=_row_available_at)
    pending_idx = 0
    ready_buffer: list[dict[str, Any]] = []
    seen_team_games: set[tuple[str, str]] = set()
    evaluated_player_games = 0
    evaluated_days = 0

    for day_idx, day in enumerate(available_days):
        day_rows = day_team_tpa_by_day[day]
        pending_idx, ready_buffer, d_tpa, d_tpm, d_min, d_games = _advance_history(
            day, pending_logs, pending_idx, ready_buffer, player_hist,
            team_allowed_tpa, team_allowed_games, seen_team_games,
        )
        league_tpa += d_tpa
        league_tpm += d_tpm
        league_min += d_min
        league_games += d_games

        if day_idx >= warmup_days and league_tpa > 0.0 and league_min > 0.0 and league_games > 0:
            evaluated_days += 1
            lg_tpp = league_tpm / league_tpa
            lg_tpa_per_min = league_tpa / league_min
            lg_team_tpa_pg = league_tpa / max(1, league_games)
            lg_min_pg = league_min / max(1, sum(len(v) for v in player_hist.values()))

            for r in day_rows:
                hist = player_hist.get(r["player_id"], [])
                if not hist:
                    continue
                evaluated_player_games += 1
                opp_factor = opponent_tpa_factor(
                    team_allowed_tpa.get(r["opp_team_id"], 0.0),
                    team_allowed_games.get(r["opp_team_id"], 0),
                    lg_team_tpa_pg,
                )
                pred = predict_three_pm(
                    hist,
                    league_tpp=lg_tpp,
                    league_tpa_per_min=lg_tpa_per_min,
                    league_minutes=lg_min_pg,
                    opp_factor=opp_factor,
                    line=1.5,
                    prior_attempts=prior_attempts,
                    prior_minutes=prior_minutes,
                    phi=phi,
                )
                season_mean = sum(h["tpm"] for h in hist) / len(hist)
                last10 = hist[-10:]
                rolling10_mean = sum(h["tpm"] for h in last10) / len(last10)

                for line in eval_lines:
                    if float(r["tpm"]) == float(line):
                        continue
                    k, is_int = line_to_over_threshold(line), float(line).is_integer() and float(line) >= 0.0
                    y = 1.0 if r["tpm"] >= k else 0.0
                    def _cp(fn, m_val):
                        po = fn(m_val, k)
                        return po if not is_int else (po / max(1e-9, 1.0 - _clamp(fn(m_val, int(line)) - po, 0.0, 1.0)))
                    p_map = {
                        "two_stage_negbin": _cp(lambda mv, kv: negbin_prob_at_least(mv, kv, phi=phi), pred["expectedTpm"]),
                        "season_poisson": _cp(poisson_prob_at_least, season_mean),
                        "rolling_10_poisson": _cp(poisson_prob_at_least, rolling10_mean),
                    }
                    for m in models:
                        pm = p_map[m]
                        ll = _log_loss_binary(y, pm)
                        losses[m].append(ll); briers[m].append(_brier_binary(y, pm))
                        cal_pairs[m].append((y, pm)); by_line_loss[m][str(line)].append(ll)

    metrics: dict[str, Any] = {}
    for m in models:
        n = len(losses[m])
        if n == 0:
            metrics[m] = {"count": 0, "logLoss": None, "brier": None, "ece": None, "byLineLogLoss": {}}
            continue
        metrics[m] = {
            "count": n,
            "logLoss": round(sum(losses[m]) / n, 6),
            "brier": round(sum(briers[m]) / n, 6),
            "ece": round(_expected_calibration_error(cal_pairs[m]), 6),
            "byLineLogLoss": {
                k: round(sum(vs) / len(vs), 6) if vs else None
                for k, vs in by_line_loss[m].items()
            },
        }
    return {
        "evaluatedDays": evaluated_days,
        "evaluatedPlayerGames": evaluated_player_games,
        "warmupDays": warmup_days,
        "observationCutoffMode": "utc-day-midnight",
        "evalLines": list(eval_lines),
        "params": {
            "priorAttempts": prior_attempts,
            "priorMinutes": prior_minutes,
            "phi": phi,
        },
        "models": metrics,
    }


def evaluate_market_benchmark(
    db_path: str | Path,
    logs: list[dict[str, Any]],
    *,
    provider: str = "stake",
    prior_attempts: float = DEFAULT_PRIOR_ATTEMPTS,
    prior_minutes: float = DEFAULT_PRIOR_MINUTES,
    phi: float = DEFAULT_OVERDISPERSION_PHI,
) -> dict[str, Any]:
    """Compare two-stage 3PM predictions vs power de-vigged historical Stake lines."""
    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute(
            """
            WITH ranked AS (
                SELECT ml.game_id,
                       substr(g.scheduled_at, 1, 10) AS day,
                       g.home_team_id,
                       g.away_team_id,
                       ml.player_id,
                       ml.line,
                       ml.over_odds,
                       ml.under_odds,
                       ml.captured_at,
                       pgl.team_id,
                       CAST(json_extract(pgl.counts_json, '$.tpm') AS REAL) AS actual,
                       ROW_NUMBER() OVER (
                           PARTITION BY ml.game_id, ml.player_id, ml.line
                           ORDER BY ml.captured_at DESC, ml.id DESC
                       ) AS rn
                FROM market_lines ml
                JOIN games g ON g.id = ml.game_id
                JOIN player_game_lines pgl
                  ON pgl.game_id = ml.game_id AND pgl.player_id = ml.player_id
                WHERE g.sport = 'basketball'
                  AND g.league = 'NBA'
                  AND g.status = 'final'
                  AND ml.provider = ?
                  AND ml.market = 'threes'
                  AND ml.scope = 'player'
                  AND ml.over_odds IS NOT NULL
                  AND ml.under_odds IS NOT NULL
                  AND ml.captured_at < g.scheduled_at
                  AND pgl.played = 1
                  AND pgl.minutes > 0
                  AND json_extract(pgl.counts_json, '$.tpm') IS NOT NULL
            )
            SELECT game_id, day, home_team_id, away_team_id, player_id, team_id,
                   line, over_odds, under_odds, captured_at, actual
            FROM ranked
            WHERE rn = 1
            ORDER BY captured_at ASC, game_id ASC, player_id ASC, line ASC
            """,
            (provider,),
        ).fetchall()
    finally:
        con.close()

    threes_rows = [dict(r) for r in rows if float(r["actual"]) != float(r["line"])]
    if not threes_rows:
        return {"count": 0, "days": 0, "marketLogLoss": None, "specialistLogLoss": None, "deltaLogLoss": None}

    by_day: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in logs:
        by_day[r["game_day"]].append(r)

    player_hist: dict[str, list[dict[str, float]]] = defaultdict(list)
    team_allowed_tpa: dict[str, float] = defaultdict(float)
    team_allowed_games: dict[str, int] = defaultdict(int)
    league_tpa = 0.0
    league_tpm = 0.0
    league_min = 0.0
    league_games = 0

    rows_by_day: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for r in threes_rows:
        rows_by_day[str(r["day"])].append(r)

    pending_logs = sorted(logs, key=_row_available_at)
    pending_idx = 0
    ready_buffer: list[dict[str, Any]] = []
    seen_team_games: set[tuple[str, str]] = set()
    mkt_losses: list[float] = []
    spec_losses: list[float] = []
    scored_days: set[str] = set()

    for r in threes_rows:
        day = str(r["day"])
        pending_idx, ready_buffer, d_tpa, d_tpm, d_min, d_games = _advance_history(
            day, pending_logs, pending_idx, ready_buffer, player_hist,
            team_allowed_tpa, team_allowed_games, seen_team_games,
            cutoff_ts=str(r["captured_at"]),
        )
        league_tpa += d_tpa
        league_tpm += d_tpm
        league_min += d_min
        league_games += d_games

        if league_tpa > 0 and league_min > 0 and league_games > 0:
            lg_tpp = league_tpm / league_tpa
            lg_tpa_per_min = league_tpa / league_min
            lg_team_tpa_pg = league_tpa / league_games
            lg_min_pg = league_min / max(1, sum(len(v) for v in player_hist.values()))
            hist = player_hist.get(r["player_id"], [])
            if not hist:
                continue
            opp_team_id = r["away_team_id"] if r["team_id"] == r["home_team_id"] else r["home_team_id"]
            opp_factor = opponent_tpa_factor(
                team_allowed_tpa.get(opp_team_id, 0.0),
                team_allowed_games.get(opp_team_id, 0),
                lg_team_tpa_pg,
            )
            pred = predict_three_pm(
                hist,
                league_tpp=lg_tpp,
                league_tpa_per_min=lg_tpa_per_min,
                league_minutes=lg_min_pg,
                opp_factor=opp_factor,
                line=float(r["line"]),
                prior_attempts=prior_attempts,
                prior_minutes=prior_minutes,
                phi=phi,
            )
            p_mkt_over = devig(float(r["over_odds"]), float(r["under_odds"]), "power")
            y_over = 1.0 if float(r["actual"]) > float(r["line"]) else 0.0
            non_push = pred["overProbability"] + pred["underProbability"]
            p_spec_cond = (pred["overProbability"] / non_push) if non_push > 0.0 else 0.0
            mkt_losses.append(_log_loss_binary(y_over, p_mkt_over))
            spec_losses.append(_log_loss_binary(y_over, p_spec_cond))
            scored_days.add(day)

    n = len(mkt_losses)
    if n == 0:
        return {"count": 0, "days": 0, "marketLogLoss": None, "specialistLogLoss": None, "deltaLogLoss": None}
    return {
        "count": n,
        "days": len(scored_days),
        "provider": provider,
        "cutoffMode": "quote-captured-at",
        "comparableToStandaloneEvaluation": False,
        "marketLogLoss": round(sum(mkt_losses) / n, 6),
        "specialistLogLoss": round(sum(spec_losses) / n, 6),
        "deltaLogLoss": round((sum(spec_losses) - sum(mkt_losses)) / n, 6),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate the shadow-only NBA Over 3PM specialist model.")
    parser.add_argument("--db", default="data/app.db", help="Path to SQLite app database.")
    parser.add_argument("--warmup-days", type=int, default=20, help="Warm-up calendar days before scoring.")
    parser.add_argument("--prior-attempts", type=float, default=DEFAULT_PRIOR_ATTEMPTS)
    parser.add_argument("--prior-minutes", type=float, default=DEFAULT_PRIOR_MINUTES)
    parser.add_argument("--phi", type=float, default=DEFAULT_OVERDISPERSION_PHI)
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")
    args = parser.parse_args(argv)

    logs = load_nba_three_pm_logs(args.db)
    evaluation = evaluate_three_pm_models(logs, warmup_days=args.warmup_days, prior_attempts=args.prior_attempts, prior_minutes=args.prior_minutes, phi=args.phi)
    market = evaluate_market_benchmark(args.db, logs, prior_attempts=args.prior_attempts, prior_minutes=args.prior_minutes, phi=args.phi)
    output = {"shadowOnly": True, "totalLogs": len(logs), "evaluation": evaluation, "marketBenchmark": market}
    print(json.dumps(output, indent=2 if not args.json else None))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
