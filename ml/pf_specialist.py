"""Shadow-only NBA personal-fouls specialist.

This module deliberately mirrors ``server/agents/pf-model.js`` without a
runtime dependency on NumPy.  It is used for chronological evaluation and for
the JS/Python parity fixture; it never changes production forecasts.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
import sqlite3
from collections import defaultdict
from pathlib import Path
from typing import Any

DEFAULT_FOUL_RATE_HALF_LIFE = 15.0
DEFAULT_PRIOR_MINUTES = 240.0
DEFAULT_OPPONENT_PRIOR_GAMES = 10.0
DEFAULT_LOW_SAMPLE_THRESHOLD = 10
DEFAULT_RECENT_FORM_WINDOW = 5
DEFAULT_OVERDISPERSION_PHI = 0.12
DEFAULT_LEAGUE_FOUL_RATE = 3.0 / 36.0
DEFAULT_LEAGUE_MINUTES = 24.0
DEFAULT_MAX_FOULS = 6


def _finite(value: Any) -> float | None:
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _round(value: float | None, digits: int = 4) -> float | None:
    return None if value is None or not math.isfinite(value) else round(value, digits)


def poisson_prob_at_least(mean: float, threshold: int) -> float:
    if threshold <= 0:
        return 1.0
    if mean <= 0:
        return 0.0
    first = math.ceil(threshold)
    term = math.exp(-mean)
    cdf = term
    for count in range(1, first):
        term *= mean / count
        cdf += term
    return _clamp(1.0 - cdf, 0.0, 1.0)


def negbin_prob_at_least(mean: float, threshold: int, phi: float = DEFAULT_OVERDISPERSION_PHI) -> float:
    if threshold <= 0:
        return 1.0
    if mean <= 0:
        return 0.0
    if phi <= 1e-9:
        return poisson_prob_at_least(mean, threshold)
    r = 1.0 / phi
    p = r / (r + mean)
    term = math.exp(r * math.log(p))
    cdf = term
    for count in range(1, math.ceil(threshold)):
        term *= ((r + count - 1.0) / count) * (1.0 - p)
        cdf += term
    return _clamp(1.0 - cdf, 0.0, 1.0)


def _nb_masses(mean: float, phi: float, max_fouls: int) -> list[float]:
    if phi <= 1e-9:
        term = math.exp(-max(0.0, mean))
        masses = [term]
        total = term
        for count in range(1, max_fouls):
            term *= max(0.0, mean) / count
            masses.append(term)
            total += term
        masses.append(max(0.0, 1.0 - total))
        return masses
    r = 1.0 / phi
    p = r / (r + max(0.0, mean))
    term = math.exp(r * math.log(p))
    masses = [term]
    total = term
    for count in range(1, max_fouls):
        term *= ((r + count - 1.0) / count) * (1.0 - p)
        masses.append(term)
        total += term
    masses.append(max(0.0, 1.0 - total))
    return masses


def bounded_mean(mean: float, *, phi: float = DEFAULT_OVERDISPERSION_PHI, max_fouls: int = DEFAULT_MAX_FOULS) -> float:
    return sum(index * mass for index, mass in enumerate(_nb_masses(mean, phi, max_fouls)))


def bounded_prob_at_least(mean: float, threshold: int, *, phi: float = DEFAULT_OVERDISPERSION_PHI, max_fouls: int = DEFAULT_MAX_FOULS) -> float:
    if threshold <= 0:
        return 1.0
    if threshold > max_fouls:
        return 0.0
    return negbin_prob_at_least(mean, threshold, phi)


def weighted_rate(history: list[dict[str, float]], *, half_life: float = DEFAULT_FOUL_RATE_HALF_LIFE,
                  league_rate: float = DEFAULT_LEAGUE_FOUL_RATE, prior_minutes: float = DEFAULT_PRIOR_MINUTES) -> float:
    decay = math.log(2.0) / max(1.0, half_life)
    weighted_fouls = weighted_minutes = 0.0
    for index, row in enumerate(reversed(history)):
        weight = math.exp(-decay * index)
        weighted_fouls += weight * float(row["pf"])
        weighted_minutes += weight * float(row["minutes"])
    return (weighted_fouls + prior_minutes * max(0.0, league_rate)) / (weighted_minutes + prior_minutes)


def weighted_minutes(history: list[dict[str, float]], *, half_life: float = 4.0, fallback: float = DEFAULT_LEAGUE_MINUTES) -> float:
    if not history:
        return fallback
    decay = math.log(2.0) / max(1.0, half_life)
    total_weight = total_minutes = 0.0
    for index, row in enumerate(reversed(history)):
        weight = math.exp(-decay * index)
        total_weight += weight
        total_minutes += weight * float(row["minutes"])
    return total_minutes / total_weight if total_weight else fallback


def score_pf_player(history: list[dict[str, float]], *, league_foul_rate: float = DEFAULT_LEAGUE_FOUL_RATE,
                    league_minutes: float = DEFAULT_LEAGUE_MINUTES, expected_minutes: float | None = None,
                    opponent_factor: float = 1.0, prior_minutes: float = DEFAULT_PRIOR_MINUTES,
                    foul_rate_half_life: float = DEFAULT_FOUL_RATE_HALF_LIFE,
                    overdispersion_phi: float = DEFAULT_OVERDISPERSION_PHI,
                    max_fouls: int = DEFAULT_MAX_FOULS, missing_games: int = 0,
                    model: str = "bounded-negative-binomial") -> dict[str, Any]:
    rows = []
    for row in history:
        minutes = _finite(row.get("minutes"))
        pf = _finite(row.get("pf", row.get("personalFouls")))
        if minutes is not None and minutes > 0 and pf is not None and pf.is_integer() and pf >= 0:
            rows.append({**row, "minutes": minutes, "pf": pf})
    baseline_minutes = weighted_minutes(rows, fallback=league_minutes)
    minutes = max(0.0, expected_minutes if expected_minutes is not None else baseline_minutes)
    opponent = _clamp(float(opponent_factor), 0.85, 1.15)
    rate = weighted_rate(rows, half_life=foul_rate_half_life, league_rate=league_foul_rate, prior_minutes=prior_minutes)
    adjusted_rate = rate * opponent
    raw_expected = minutes * adjusted_rate
    expected = bounded_mean(raw_expected, phi=overdispersion_phi, max_fouls=max_fouls) if model == "bounded-negative-binomial" else raw_expected
    if model == "poisson":
        tail = lambda threshold: poisson_prob_at_least(raw_expected, threshold)
    elif model == "negative-binomial":
        tail = lambda threshold: negbin_prob_at_least(raw_expected, threshold, overdispersion_phi)
    else:
        tail = lambda threshold: bounded_prob_at_least(raw_expected, threshold, phi=overdispersion_phi, max_fouls=max_fouls)
    probability = {
        f"p{threshold}Plus": _clamp(tail(threshold), 0.0, 1.0)
        for threshold in range(1, max_fouls + 1)
    }
    recent = rows[-DEFAULT_RECENT_FORM_WINDOW:]
    recent_minutes = sum(row["minutes"] for row in recent)
    recent_rate = sum(row["pf"] for row in recent) / recent_minutes if recent_minutes else None
    codes: list[str] = []
    if len(rows) < DEFAULT_LOW_SAMPLE_THRESHOLD:
        codes.append("LOW_SAMPLE_SIZE")
    if missing_games > 0:
        codes.append("MISSING_PF_HISTORY")
    if rate >= league_foul_rate * 1.2:
        codes.append("HIGH_FOUL_RATE")
    if rate <= league_foul_rate * 0.8:
        codes.append("LOW_FOUL_RATE")
    if opponent >= 1.03:
        codes.extend(("HIGH_FOUL_DRAW_OPPONENT", "HIGH_CONTACT_MATCHUP"))
    if opponent <= 0.97:
        codes.append("LOW_FOUL_DRAW_OPPONENT")
    if recent_rate is not None and recent_rate >= rate * 1.2:
        codes.append("RECENT_FOUL_SPIKE")
    if recent_rate is not None and recent_rate <= rate * 0.8:
        codes.append("RECENT_FOUL_DECLINE")
    if any(row["pf"] >= 5 for row in rows):
        codes.append("FOUL_TROUBLE_RISK")
    if len(rows) >= 20 and missing_games == 0:
        reliability = "High"
    elif len(rows) >= DEFAULT_LOW_SAMPLE_THRESHOLD and missing_games <= max(1, int(len(rows) * 0.1)):
        reliability = "Medium"
    else:
        reliability = "Low"
    result = {
        "games": len(rows), "missingGames": missing_games, "expectedMinutes": _round(minutes, 2),
        "foulRatePerMinute": _round(rate, 6), "adjustedFoulRatePerMinute": _round(adjusted_rate, 6),
        "foulsPer36": _round(adjusted_rate * 36.0, 3), "opponentFactor": _round(opponent, 4), "opponentAdjustmentPct": _round((opponent - 1.0) * 100.0, 2),
        "rawExpectedPersonalFouls": _round(raw_expected, 4), "expectedPersonalFouls": _round(expected, 4),
        "recentFoulRatePerMinute": _round(recent_rate, 6) if recent_rate is not None else None,
        "recentFoulsPer36": _round(recent_rate * 36.0, 3) if recent_rate is not None else None,
        "lastFiveFouls": [row["pf"] for row in rows[-5:]],
        "lastTenFouls": [row["pf"] for row in rows[-10:]], "lastTwentyFouls": [row["pf"] for row in rows[-20:]],
        "foulOutRate": sum(row["pf"] >= 6 for row in rows) / len(rows) if rows else None,
        "probabilities": probability, "dataReliability": reliability, "reasonCodes": list(dict.fromkeys(codes)),
        "model": model, "maxFouls": max_fouls,
    }
    result["expectedFouls"] = result["expectedPersonalFouls"]
    result.update(probability)
    return result


predict_pf = score_pf_player


def load_nba_pf_logs(db_path: str | Path) -> list[dict[str, Any]]:
    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute("""
            SELECT g.id AS game_id, substr(g.scheduled_at, 1, 10) AS game_day, g.scheduled_at,
                   g.updated_at AS game_updated_at, pgl.updated_at AS line_updated_at,
                   pgl.personal_fouls_imported_at AS pf_line_imported_at,
                   pgl.personal_fouls_observed_at AS pf_line_observed_at,
                   pfo.latest_imported_at AS pf_imported_at, pfo.latest_observed_at AS pf_observed_at,
                   pgl.player_id, pgl.team_id, pgl.minutes,
                   CAST(json_extract(pgl.counts_json, '$.pf') AS REAL) AS pf
            FROM player_game_lines pgl JOIN games g ON g.id = pgl.game_id
            LEFT JOIN (
                SELECT game_id, player_id, MAX(imported_at) AS latest_imported_at,
                       MAX(observed_at) AS latest_observed_at
                FROM personal_foul_observations
                GROUP BY game_id, player_id
            ) pfo ON pfo.game_id = pgl.game_id AND pfo.player_id = pgl.player_id
            WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.status = 'final'
              AND COALESCE(pgl.played, 1) = 1 AND pgl.minutes > 0
              AND json_extract(pgl.counts_json, '$.pf') IS NOT NULL
            ORDER BY g.scheduled_at ASC, g.id ASC, pgl.player_id ASC
        """).fetchall()
    finally:
        con.close()
    return [dict(row) for row in rows if _finite(row["pf"]) is not None and _finite(row["minutes"]) is not None]


def _timestamp_ms(value: Any) -> float:
    try:
        text = str(value or "").replace("Z", "+00:00")
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() * 1000.0
    except (TypeError, ValueError, OverflowError):
        return float("-inf")


def _available_at(row: dict[str, Any]) -> float:
    return max(_timestamp_ms(row.get(key)) for key in ("scheduled_at", "game_updated_at", "line_updated_at", "pf_line_imported_at", "pf_line_observed_at", "pf_imported_at", "pf_observed_at"))


def evaluate_chronological(logs: list[dict[str, Any]], *, warmup_days: int = 20) -> dict[str, Any]:
    """Evaluate final probabilities by UTC game day with no same-day history."""
    by_day: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in logs:
        by_day[str(row["game_day"])].append(row)
    days = sorted(by_day)
    histories: dict[str, list[dict[str, float]]] = defaultdict(list)
    results: list[dict[str, float]] = []
    for index, day in enumerate(days):
        for row in by_day[day]:
            cutoff = str(row.get("scheduled_at") or f"{day}T00:00:00Z")
            cutoff_ms = _timestamp_ms(cutoff)
            history = [candidate for candidate in histories[row["player_id"]]
                       if _timestamp_ms(candidate.get("scheduled_at")) < cutoff_ms and _available_at(candidate) <= cutoff_ms]
            if index >= warmup_days and history:
                prediction = score_pf_player([{"minutes": candidate["minutes"], "pf": candidate["pf"]} for candidate in history])
                actual = float(row["pf"])
                results.append({"gameDay": day, "playerId": row["player_id"], "actual": actual, "expected": prediction["expectedPersonalFouls"], "p1Plus": prediction["probabilities"]["p1Plus"], "p2Plus": prediction["probabilities"]["p2Plus"], "p3Plus": prediction["probabilities"]["p3Plus"], "p4Plus": prediction["probabilities"]["p4Plus"], "p5Plus": prediction["probabilities"]["p5Plus"], "p6Plus": prediction["probabilities"]["p6Plus"]})
        for row in by_day[day]:
            histories[row["player_id"]].append({
                "minutes": float(row["minutes"]), "pf": float(row["pf"]),
                "scheduled_at": row.get("scheduled_at"), "game_updated_at": row.get("game_updated_at"),
                "line_updated_at": row.get("line_updated_at"), "pf_imported_at": row.get("pf_imported_at"),
                "pf_observed_at": row.get("pf_observed_at"), "pf_line_imported_at": row.get("pf_line_imported_at"),
                "pf_line_observed_at": row.get("pf_line_observed_at"),
            })
    if not results:
        return {"warmupDays": warmup_days, "evaluatedDays": 0, "evaluatedPlayerGames": 0, "mae": None, "rmse": None, "thresholds": {}}
    mae = sum(abs(row["expected"] - row["actual"]) for row in results) / len(results)
    rmse = math.sqrt(sum((row["expected"] - row["actual"]) ** 2 for row in results) / len(results))
    thresholds = {}
    for threshold in range(1, 7):
        key = f"p{threshold}Plus"
        brier = sum((row[key] - (row["actual"] >= threshold)) ** 2 for row in results) / len(results)
        thresholds[key] = {"count": len(results), "brier": brier}
    return {"warmupDays": warmup_days, "evaluatedDays": len({row["gameDay"] for row in results}), "evaluatedPlayerGames": len(results), "mae": mae, "rmse": rmse, "thresholds": thresholds}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Evaluate the shadow NBA personal-fouls specialist")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--warmup-days", type=int, default=20)
    args = parser.parse_args(argv)
    print(json.dumps(evaluate_chronological(load_nba_pf_logs(args.db), warmup_days=args.warmup_days), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
