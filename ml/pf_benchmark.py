"""Chronological PF benchmark entry point.

The benchmark is intentionally research-only: it reports accuracy and
calibration, but does not publish recommendations or alter model weights.
"""

from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from typing import Any

try:
    from ml.pf_specialist import evaluate_chronological, load_nba_pf_logs, score_pf_player
except ModuleNotFoundError:  # direct ``python ml/pf_benchmark.py`` invocation
    from pf_specialist import evaluate_chronological, load_nba_pf_logs, score_pf_player


def _log_loss(y: float, probability: float) -> float:
    p = max(1e-6, min(1.0 - 1e-6, probability))
    return -(y * math.log(p) + (1.0 - y) * math.log(1.0 - p))


def evaluate_rows(rows: list[dict[str, Any]], *, threshold: int = 2) -> dict[str, Any]:
    scored = [row for row in rows if row.get("actual") is not None and row.get("probability") is not None]
    if not scored:
        return {"count": 0, "mae": None, "rmse": None, "brier": None, "logLoss": None, "calibrationError": None}
    errors = [float(row["expected"]) - float(row["actual"]) for row in scored]
    labels = [1.0 if float(row["actual"]) >= threshold else 0.0 for row in scored]
    probs = [float(row["probability"]) for row in scored]
    bins: dict[int, list[int]] = defaultdict(list)
    for index, probability in enumerate(probs): bins[min(9, int(max(0.0, min(0.999999, probability)) * 10))].append(index)
    ece = sum(len(indices) / len(scored) * abs(sum(labels[i] for i in indices) / len(indices) - sum(probs[i] for i in indices) / len(indices)) for indices in bins.values())
    return {"count": len(scored), "mae": sum(abs(error) for error in errors) / len(errors), "rmse": math.sqrt(sum(error * error for error in errors) / len(errors)), "brier": sum((prob - label) ** 2 for prob, label in zip(probs, labels)) / len(probs), "logLoss": sum(_log_loss(label, prob) for label, prob in zip(labels, probs)) / len(probs), "calibrationError": ece}


def benchmark(db_path: str = "data/app.db", *, warmup_days: int = 20) -> dict[str, Any]:
    return {"model": "pf-specialist-v1", "cutoffMode": "strict-pre-game-UTC-day", "chronological": evaluate_chronological(load_nba_pf_logs(db_path), warmup_days=warmup_days), "coverage": {"source": "player_game_lines", "nullPersonalFoulsExcluded": True}}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the research-only PF benchmark")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--warmup-days", type=int, default=20)
    args = parser.parse_args(argv)
    print(json.dumps(benchmark(args.db, warmup_days=args.warmup_days), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
