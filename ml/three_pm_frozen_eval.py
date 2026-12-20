"""Evaluate exact frozen production 3PM Specialist probabilities against final results.

Unlike the research baseline evaluator in `ml/three_pm_specialist.py`, this module
never recomputes probabilities. It reads the exact frozen `p1Plus..p4Plus` values
recorded in `agent_runs.result_json` before tipoff and settles them against finalized
`player_game_lines.counts_json` rows, separating:
- model versions (`byVersion`) and cohorts (`all` vs `shortlisted`)
- confirmed DNPs vs unresolved missing player-game records vs malformed stats
- unique games and game days
"""

from __future__ import annotations

import argparse
import json
import math
import sqlite3
from collections import defaultdict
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
            "observedRate": None,
            "meanPredicted": None,
            "logLoss": None,
            "brier": None,
            "ece": None,
        }
    eps = 1e-12
    n = len(pairs)
    observed_rate = sum(y for y, _ in pairs) / n
    mean_pred = sum(p for _, p in pairs) / n
    ll = sum(
        -(y * math.log(_clamp(p, eps, 1.0 - eps)) + (1.0 - y) * math.log(_clamp(1.0 - p, eps, 1.0 - eps)))
        for y, p in pairs
    ) / n
    brier = sum((p - y) ** 2 for y, p in pairs) / n
    ece = _expected_calibration_error(pairs)
    return {
        "count": n,
        "observedRate": round(observed_rate, 6),
        "meanPredicted": round(mean_pred, 6),
        "logLoss": round(ll, 6),
        "brier": round(brier, 6),
        "ece": round(ece, 6),
    }


def evaluate_frozen_three_pm_runs(
    db_path: str | Path,
    *,
    season: str = "2026/27",
    agent_version: str | None = None,
    run_id: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
) -> dict[str, Any]:
    """Settle the latest pre-tipoff frozen projection for each (game_id, player_id)."""
    from_dt = _parse_utc(f"{from_date}T00:00:00Z") if from_date and len(from_date) == 10 else _parse_utc(from_date)
    if from_date is not None and from_dt is None:
        raise ValueError(f"invalid from_date: {from_date!r}")
    to_dt = _parse_utc(f"{to_date}T23:59:59.999999Z") if to_date and len(to_date) == 10 else _parse_utc(to_date)
    if to_date is not None and to_dt is None:
        raise ValueError(f"invalid to_date: {to_date!r}")

    clauses = [
        "agent_name = 'three-pm-specialist'",
        "sport = 'basketball'",
        "season = ?",
        "status = 'completed'",
        "completed_at IS NOT NULL",
    ]
    params: list[Any] = [season]
    if agent_version is not None:
        clauses.append("agent_version = ?")
        params.append(str(agent_version))
    if run_id is not None:
        clauses.append("id = ?")
        params.append(str(run_id))

    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        run_rows = con.execute(
            f"""
            SELECT id, agent_version, completed_at, result_json
            FROM agent_runs
            WHERE {' AND '.join(clauses)}
            """,
            params,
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

    parsed_runs = []
    for run in run_rows:
        completed_dt = _parse_utc(run["completed_at"])
        if completed_dt is None:
            continue
        parsed_runs.append((completed_dt, str(run["id"]), run))
    parsed_runs.sort(key=lambda entry: (entry[0], entry[1]))

    frozen: dict[tuple[str, str], dict[str, Any]] = {}
    excluded_post_tipoff = 0
    for completed_dt, _, run in parsed_runs:
        completed_at = completed_dt.isoformat()
        try:
            payload = json.loads(run["result_json"] or "{}")
        except json.JSONDecodeError:
            continue
        shortlisted_keys = {
            (c.get("gameId"), c.get("playerId"))
            for c in (payload.get("overCandidates") or [])
            if c.get("gameId") and c.get("playerId")
        }
        for item in payload.get("projections") or []:
            game_id = item.get("gameId")
            player_id = item.get("playerId")
            if not game_id or not player_id:
                continue
            game = games.get(game_id)
            scheduled_dt = _parse_utc(game["scheduledAt"]) if game else None
            if not game or scheduled_dt is None:
                continue
            if from_dt is not None and scheduled_dt < from_dt:
                continue
            if to_dt is not None and scheduled_dt > to_dt:
                continue
            if completed_dt >= scheduled_dt:
                excluded_post_tipoff += 1
                continue
            frozen[(game_id, player_id)] = {
                "runId": run["id"],
                "agentVersion": str(run["agent_version"]),
                "completedAt": completed_at,
                "scheduledDay": scheduled_dt.date().isoformat(),
                "isShortlisted": (game_id, player_id) in shortlisted_keys,
                "item": item,
            }

    by_threshold: dict[str, list[tuple[float, float]]] = {f"{k}+": [] for k, _ in THRESHOLDS}
    all_pairs: list[tuple[float, float]] = []
    shortlisted_pairs: list[tuple[float, float]] = []
    version_buckets: dict[str, dict[str, Any]] = defaultdict(lambda: {
        "settledPlayerGames": 0,
        "pendingPlayerGames": 0,
        "confirmedDnp": 0,
        "missingPlayerGameRecord": 0,
        "malformedOrMissingTpm": 0,
        "games": set(),
        "gameDays": set(),
        "pairs": [],
        "shortlistedPairs": [],
    })

    settled_player_games = 0
    pending_games = 0
    confirmed_dnp = 0
    missing_record = 0
    malformed_tpm = 0
    excluded_missing_prob = 0
    settled_games: set[str] = set()
    settled_days: set[str] = set()
    unresolved_missing_records: list[dict[str, Any]] = []

    for (game_id, player_id), entry in frozen.items():
        ver = entry["agentVersion"]
        vb = version_buckets[ver]
        game = games[game_id]
        if game["status"] != "final":
            pending_games += 1
            vb["pendingPlayerGames"] += 1
            continue
        actual = actuals.get((game_id, player_id))
        if actual is None:
            missing_record += 1
            vb["missingPlayerGameRecord"] += 1
            unresolved_missing_records.append({
                "gameId": game_id,
                "playerId": player_id,
                "playerName": entry["item"].get("playerName"),
                "teamName": entry["item"].get("teamName"),
                "agentVersion": ver,
                "runId": entry["runId"],
            })
            continue
        if actual["played"] != 1 or actual["minutes"] <= 0.0:
            confirmed_dnp += 1
            vb["confirmedDnp"] += 1
            continue
        if actual["tpm"] is None or not math.isfinite(actual["tpm"]):
            malformed_tpm += 1
            vb["malformedOrMissingTpm"] += 1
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
            vb["pairs"].append(pair)
            if entry["isShortlisted"]:
                shortlisted_pairs.append(pair)
                vb["shortlistedPairs"].append(pair)
        if has_any:
            settled_player_games += 1
            settled_games.add(game_id)
            settled_days.add(entry["scheduledDay"])
            vb["settledPlayerGames"] += 1
            vb["games"].add(game_id)
            vb["gameDays"].add(entry["scheduledDay"])

    by_version = {
        ver: {
            "settledPlayerGames": vb["settledPlayerGames"],
            "pendingPlayerGames": vb["pendingPlayerGames"],
            "uniqueGames": len(vb["games"]),
            "uniqueGameDays": len(vb["gameDays"]),
            "exclusions": {
                "confirmedDnp": vb["confirmedDnp"],
                "missingPlayerGameRecord": vb["missingPlayerGameRecord"],
                "malformedOrMissingTpm": vb["malformedOrMissingTpm"],
            },
            "overall": _metrics(vb["pairs"]),
            "shortlisted": _metrics(vb["shortlistedPairs"]),
        }
        for ver, vb in sorted(version_buckets.items())
    }

    return {
        "season": season,
        "filters": {
            "agentVersion": agent_version,
            "runId": run_id,
            "fromDate": from_date,
            "toDate": to_date,
        },
        "completedRuns": len(run_rows),
        "frozenPlayerGames": len(frozen),
        "settledPlayerGames": settled_player_games,
        "pendingPlayerGames": pending_games,
        "uniqueSettledGames": len(settled_games),
        "uniqueSettledGameDays": len(settled_days),
        "exclusions": {
            "postTipoff": excluded_post_tipoff,
            "confirmedDnp": confirmed_dnp,
            "missingPlayerGameRecord": missing_record,
            "malformedOrMissingTpm": malformed_tpm,
            "missingThresholdProb": excluded_missing_prob,
        },
        "unresolvedMissingRecords": unresolved_missing_records,
        "overall": _metrics(all_pairs),
        "byCohort": {
            "all": _metrics(all_pairs),
            "shortlisted": _metrics(shortlisted_pairs),
        },
        "byVersion": by_version,
        "byThreshold": {label: _metrics(pairs) for label, pairs in by_threshold.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate frozen production 3PM Specialist forecasts.")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--season", default="2026/27")
    parser.add_argument("--agent-version", default=None)
    parser.add_argument("--run-id", default=None)
    parser.add_argument("--from-date", default=None)
    parser.add_argument("--to-date", default=None)
    args = parser.parse_args()
    print(json.dumps(evaluate_frozen_three_pm_runs(
        args.db,
        season=args.season,
        agent_version=args.agent_version,
        run_id=args.run_id,
        from_date=args.from_date,
        to_date=args.to_date,
    ), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
