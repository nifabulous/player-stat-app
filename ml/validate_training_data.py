#!/usr/bin/env python3
"""Validate Player Stat Lab's settled prediction export before ML training.

This intentionally has no third-party dependency. It is a gatekeeper for the
future challenger model: it can say "not ready" without installing pandas or
scikit-learn, and strict mode gives CI/automation a non-zero exit status.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import sys
from collections import Counter
from pathlib import Path


STAT_KEYS = ("minutes", "points", "rebounds", "assists", "threes", "pointsAssists", "pra")
REQUIRED_STAT_KEYS = ("minutes", "points", "rebounds", "assists", "threes", "pra")
# Keep the dependency-free readiness gate aligned with the Node export and the
# Python challenger. A stale value here blocks every learning handoff before
# the trainer gets a chance to evaluate the data.
SCHEMA_VERSION = 4


def number(value):
    try:
        if value in (None, ""):
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_timestamp(value):
    if not value:
        return None
    try:
        return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def csv_row(row):
    actual = {
        "minutes": number(row.get("actualMinutes")),
        "points": number(row.get("actualPoints")),
        "rebounds": number(row.get("actualRebounds")),
        "assists": number(row.get("actualAssists")),
        "threes": number(row.get("actualThrees")),
        "pointsAssists": number(row.get("actualPointsAssists")),
        "pra": number(row.get("actualPra")),
    }
    return {
        "schemaVersion": int(row.get("schemaVersion") or 0),
        "predictionId": row.get("predictionId"),
        "scheduledAt": row.get("scheduledAt"),
        "cutoffAt": row.get("cutoffAt"),
        "actual": actual,
    }


def load_rows(path):
    if path.suffix.lower() == ".csv":
        with path.open(newline="", encoding="utf-8") as handle:
            return [csv_row(row) for row in csv.DictReader(handle)]
    rows = []
    with path.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid JSON on line {line_number}: {exc.msg}") from exc
    return rows


def validate(rows, minimum_rows=50, preferred_rows=300):
    stat_rows = {
        key: sum(number((row.get("actual") or {}).get(key)) is not None for row in rows)
        for key in STAT_KEYS
    }
    prediction_ids = [row.get("predictionId") for row in rows]
    duplicate_prediction_ids = sum(count - 1 for count in Counter(prediction_ids).values() if count > 1)
    # One settled outcome must be one training row, whichever model versions forecast it.
    player_games = [(row.get("playerId"), row.get("gameId")) for row in rows]
    duplicate_player_games = sum(count - 1 for count in Counter(player_games).values() if count > 1)
    cutoff_violations = 0
    for row in rows:
        cutoff = parse_timestamp(row.get("cutoffAt"))
        scheduled = parse_timestamp(row.get("scheduledAt"))
        if cutoff is None or scheduled is None or cutoff >= scheduled:
            cutoff_violations += 1
    dates = sorted(row.get("scheduledAt") for row in rows if row.get("scheduledAt"))
    schema_versions = {row.get("schemaVersion") for row in rows}
    schema_mismatches = sum(1 for row in rows if row.get("schemaVersion") != SCHEMA_VERSION)
    missing_rows = max(0, minimum_rows - min([len(rows), *(stat_rows[key] for key in REQUIRED_STAT_KEYS)]))
    quality = {
        "duplicate_prediction_ids": duplicate_prediction_ids,
        "duplicate_player_games": duplicate_player_games,
        "cutoff_violations": cutoff_violations,
        "schema_mismatches": schema_mismatches,
    }
    ready = missing_rows == 0 and all(value == 0 for value in quality.values())
    if ready and len(rows) >= preferred_rows:
        next_step = "Preferred sample size reached; run the Python challenger."
    elif ready:
        next_step = f"Minimum sample reached; collect {preferred_rows - len(rows)} more rows for the preferred sample."
    elif missing_rows > 0:
        next_step = f"Collect {missing_rows} more settled rows before training."
    else:
        failing = ", ".join(f"{name}={value}" for name, value in quality.items() if value)
        next_step = f"Blocked by data quality ({failing}); re-export with the current schema and one row per player-game."
    return {
        "schema_version": SCHEMA_VERSION,
        "rows": len(rows),
        "stats": stat_rows,
        "missing_rows": missing_rows,
        "ready_for_training": ready,
        "threshold": {"minimum_rows": minimum_rows, "preferred_rows": preferred_rows},
        "quality": quality,
        "schema_versions": sorted(value for value in schema_versions if value is not None),
        "date_range": {"from": dates[0] if dates else None, "to": dates[-1] if dates else None},
        "next_step": next_step,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--minimum-rows", type=int, default=50)
    parser.add_argument("--preferred-rows", type=int, default=300)
    parser.add_argument("--strict", action="store_true", help="exit 2 when the training gate is not ready")
    args = parser.parse_args(argv)
    if args.minimum_rows < 1 or args.preferred_rows < args.minimum_rows:
        parser.error("preferred-rows must be at least minimum-rows, and minimum-rows must be positive")
    try:
        report = validate(load_rows(args.input), args.minimum_rows, args.preferred_rows)
    except (OSError, ValueError) as exc:
        print(json.dumps({"error": str(exc)}))
        return 1
    print(json.dumps(report, separators=(",", ":")))
    return 2 if args.strict and not report["ready_for_training"] else 0


if __name__ == "__main__":
    sys.exit(main())
