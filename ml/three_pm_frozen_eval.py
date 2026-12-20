"""Evaluate exact frozen production 3PM Specialist probabilities against final results.

Unlike the research baseline evaluator in `ml/three_pm_specialist.py`, this module
never recomputes probabilities. It reads the exact frozen `p1Plus..p4Plus` values
recorded in `agent_runs.result_json` before tipoff and settles them against finalized
`player_game_lines.counts_json.tpm` rows.
"""

from __future__ import annotations

import argparse
import json
import math
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ml.three_pm_specialist import _clamp, _expected_calibration_error

THRESHOLDS: tuple[tuple[int, str], ...] = (
    (1, "p1Plus"),
    (2, "p2Plus"),
    (3, "p3Plus"),
    (4, "p4Plus"),
)


def _parse_utc(value: Any) -> datetime | None:
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _metrics(pairs: list[tuple[float, float]]) -> dict[str, Any]:
    if not pairs:
        return {
            "count": 0,
            "hitRate": None,
            "meanPredicted": None,
            "logLoss": None,
            "brier": None,
            "ece": None,
        }
    eps = 1e-12
    n = len(pairs)
    hit_rate = sum(y for y, _ in pairs) / n
    mean_pred = sum(p for _, p in pairs) / n
    ll = sum(
        -(y * math.log(_clamp(p, eps, 1.0 - eps)) + (1.0 - y) * math.log(_clamp(1.0 - p, eps, 1.0 - eps)))
        for y, p in pairs
    ) / n
    brier = sum((p - y) ** 2 for y, p in pairs) / n
    ece = _expected_calibration_error(pairs)
    return {
        "count": n,
        "hitRate": round(hit_rate, 6),
        "meanPredicted": round(mean_pred, 6),
        "logLoss": round(ll, 6),
        "brier": round(brier, 6),
        "ece": round(ece, 6),
    }


def evaluate_frozen_three_pm_runs(
    db_path: str | Path,
    *,
    season: str = "2026/27",
) -> dict[str, Any]:
    """Settle the latest pre-tipoff frozen projection for each (game_id, player_id)."""
    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        run_rows = con.execute(
            """
            SELECT id, agent_version, completed_at, result_json
            FROM agent_runs
            WHERE agent_name = 'three-pm-specialist'
              AND sport = 'basketball'
              AND season = ?
              AND status = 'completed'
              AND completed_at IS NOT NULL
            ORDER BY completed_at ASC, id ASC
            """,
            (season,),
        ).fetchall()

        game_rows = con.execute(
            """
            SELECT id, scheduled_at, status
            FROM games
            WHERE sport = 'basketball' AND league = 'NBA' AND season = ?
            """,
            (season,),
        ).fetchall()
        games = {r["id"]: {"scheduledAt": r["scheduled_at"], "status": r["status"]} for r in game_rows}

        actual_rows = con.execute(
            """
            SELECT pgl.game_id, pgl.player_id, pgl.played, pgl.minutes, pgl.counts_json
            FROM player_game_lines pgl
            JOIN games g ON g.id = pgl.game_id
            WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
            """,
            (season,),
        ).fetchall()
        actuals = {}
        for r in actual_rows:
            tpm_val: float | None = None
            try:
                counts = json.loads(r["counts_json"] or "{}")
                raw_tpm = counts.get("tpm") if isinstance(counts, dict) else None
                if isinstance(raw_tpm, (int, float)) and not isinstance(raw_tpm, bool) and math.isfinite(raw_tpm) and raw_tpm >= 0:
                    tpm_val = float(raw_tpm)
            except (json.JSONDecodeError, TypeError):
                tpm_val = None
            actuals[(r["game_id"], r["player_id"])] = {
                "played": int(r["played"] or 0),
                "minutes": float(r["minutes"] or 0.0),
                "tpm": tpm_val,
            }
    finally:
        con.close()

    # Sort runs by normalized UTC instant, not lexical string order.
    parsed_runs = []
    for run in run_rows:
        completed_dt = _parse_utc(run["completed_at"])
        if completed_dt is None:
            continue
        parsed_runs.append((completed_dt, str(run["id"]), run))
    parsed_runs.sort(key=lambda entry: (entry[0], entry[1]))

    # Keep the latest strictly pre-tipoff projection per (game_id, player_id).
    frozen: dict[tuple[str, str], dict[str, Any]] = {}
    excluded_post_tipoff = 0
    for completed_dt, _, run in parsed_runs:
        completed_at = completed_dt.isoformat()
        try:
            payload = json.loads(run["result_json"] or "{}")
        except json.JSONDecodeError:
            continue
        for item in payload.get("projections") or []:
            game_id = item.get("gameId")
            player_id = item.get("playerId")
            if not game_id or not player_id:
                continue
            game = games.get(game_id)
            scheduled_dt = _parse_utc(game["scheduledAt"]) if game else None
            if not game or scheduled_dt is None:
                continue
            if completed_dt >= scheduled_dt:
                excluded_post_tipoff += 1
                continue
            frozen[(game_id, player_id)] = {
                "runId": run["id"],
                "agentVersion": run["agent_version"],
                "completedAt": completed_at,
                "item": item,
            }

    by_threshold: dict[str, list[tuple[float, float]]] = {f"{k}+": [] for k, _ in THRESHOLDS}
    all_pairs: list[tuple[float, float]] = []
    settled_player_games = 0
    pending_games = 0
    excluded_dnp = 0
    excluded_missing_prob = 0

    for (game_id, player_id), entry in frozen.items():
        game = games[game_id]
        if game["status"] != "final":
            pending_games += 1
            continue
        actual = actuals.get((game_id, player_id))
        if not actual or actual["played"] != 1 or actual["minutes"] <= 0.0 or actual["tpm"] is None or not math.isfinite(actual["tpm"]):
            excluded_dnp += 1
            continue
        item = entry["item"]
        has_any = False
        for k, field in THRESHOLDS:
            prob = item.get(field)
            if prob is None or not isinstance(prob, (int, float)) or not math.isfinite(prob):
                excluded_missing_prob += 1
                continue
            has_any = True
            pair = (1.0 if actual["tpm"] >= k else 0.0, float(_clamp(prob, 0.0, 1.0)))
            by_threshold[f"{k}+"].append(pair)
            all_pairs.append(pair)
        if has_any:
            settled_player_games += 1

    return {
        "season": season,
        "completedRuns": len(run_rows),
        "frozenPlayerGames": len(frozen),
        "settledPlayerGames": settled_player_games,
        "pendingPlayerGames": pending_games,
        "exclusions": {
            "postTipoff": excluded_post_tipoff,
            "dnpOrMissingStat": excluded_dnp,
            "missingThresholdProb": excluded_missing_prob,
        },
        "overall": _metrics(all_pairs),
        "byThreshold": {label: _metrics(pairs) for label, pairs in by_threshold.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate frozen production 3PM Specialist forecasts.")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--season", default="2026/27")
    args = parser.parse_args()
    print(json.dumps(evaluate_frozen_three_pm_runs(args.db, season=args.season), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
