#!/usr/bin/env python3
"""Validate the dependency-free football point-in-time replay export."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from collections import Counter
from pathlib import Path


SCHEMA_VERSION = 1
TARGET_KEYS = ("minutes", "goals", "assists", "shots", "shotsOnTarget", "rating")
REQUIRED_TARGET_KEYS = ("minutes", "goals", "assists")


def number(value):
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def timestamp(value):
    if not value:
        return None
    try:
        return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def load_rows(path: Path):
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
    replay_ids = [row.get("replayId") for row in rows]
    player_games = [(row.get("playerId"), row.get("gameId")) for row in rows]
    duplicate_replay_ids = sum(count - 1 for count in Counter(replay_ids).values() if count > 1)
    duplicate_player_games = sum(count - 1 for count in Counter(player_games).values() if count > 1)
    cutoff_violations = 0
    feature_violations = 0
    for row in rows:
        cutoff = timestamp(row.get("cutoffAt"))
        scheduled = timestamp(row.get("scheduledAt"))
        if cutoff is None or scheduled is None or cutoff >= scheduled:
            cutoff_violations += 1
        feature = row.get("featureSnapshot") or {}
        player = feature.get("player") or {}
        if number(player.get("priorAppearances")) is None or number(player.get("priorAppearances")) < 0:
            feature_violations += 1
    schema_mismatches = sum(1 for row in rows if row.get("schemaVersion") != SCHEMA_VERSION)
    sport_mismatches = sum(1 for row in rows if row.get("sport") != "football")
    target_rows = {
        key: sum(number((row.get("target") or {}).get(key)) is not None for row in rows)
        for key in TARGET_KEYS
    }
    dates = sorted(row.get("scheduledAt") for row in rows if row.get("scheduledAt"))
    quality = {
        "duplicate_replay_ids": duplicate_replay_ids,
        "duplicate_player_games": duplicate_player_games,
        "cutoff_violations": cutoff_violations,
        "feature_violations": feature_violations,
        "schema_mismatches": schema_mismatches,
        "sport_mismatches": sport_mismatches,
    }
    # Transfermarkt records minutes, goals and assists reliably, while shots-on-target and ratings are
    # provider-specific. Optional targets remain visible in the report without blocking a core model.
    missing_rows = max(0, minimum_rows - min([len(rows), *(target_rows[key] for key in REQUIRED_TARGET_KEYS)]))
    ready = missing_rows == 0 and all(value == 0 for value in quality.values())
    if ready and len(rows) >= preferred_rows:
        next_step = "Preferred sample size reached; train a time-split football challenger."
    elif ready:
        next_step = f"Minimum sample reached; collect {preferred_rows - len(rows)} more rows for the preferred sample."
    elif missing_rows > 0:
        next_step = f"Collect {missing_rows} more rows with measured target stats before training."
    else:
        failing = ", ".join(f"{name}={value}" for name, value in quality.items() if value)
        next_step = f"Blocked by replay quality ({failing}); regenerate the export from canonical tables."
    return {
        "schema_version": SCHEMA_VERSION,
        "rows": len(rows),
        "targets": target_rows,
        "missing_rows": missing_rows,
        "ready_for_training": ready,
        "threshold": {"minimum_rows": minimum_rows, "preferred_rows": preferred_rows},
        "quality": quality,
        "date_range": {"from": dates[0] if dates else None, "to": dates[-1] if dates else None},
        "next_step": next_step,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--minimum-rows", type=int, default=50)
    parser.add_argument("--preferred-rows", type=int, default=300)
    parser.add_argument("--strict", action="store_true", help="exit 2 when the replay gate is not ready")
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
