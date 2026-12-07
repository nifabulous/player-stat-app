#!/usr/bin/env python3
"""Evaluate a small, time-split football challenger without third-party packages.

This is deliberately a research trainer for appearance-conditional targets. It never promotes a model or
pretends that a recorded appearance is evidence that a player was available to play.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import sys
from pathlib import Path


SCHEMA_VERSION = 1
TARGETS = ("minutes", "goals", "assists")
MODEL_NAME = "football-ridge-challenger"
MODEL_VERSION = "0.1"


def number(value):
    try:
        if value is None or value == "":
            return None
        result = float(value)
        return result if math.isfinite(result) else None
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


def flatten(value, prefix, output):
    if isinstance(value, bool):
        output[prefix] = 1.0 if value else 0.0
    elif isinstance(value, (int, float)) and math.isfinite(float(value)):
        output[prefix] = float(value)
    elif isinstance(value, dict):
        for key in sorted(value):
            flatten(value[key], f"{prefix}.{key}" if prefix else str(key), output)


def feature_names(rows):
    names = set()
    for row in rows:
        values = {}
        flatten(row.get("featureSnapshot") or {}, "", values)
        names.update(values)
    return sorted(names)


def feature_vector(row, names):
    values = {}
    flatten(row.get("featureSnapshot") or {}, "", values)
    return [values.get(name, 0.0) for name in names]


def target_value(row, key):
    return number((row.get("target") or {}).get(key))


def baseline_value(row, key):
    last5 = ((row.get("featureSnapshot") or {}).get("player") or {}).get("last5") or {}
    return number(last5.get(key))


def mean(values):
    return sum(values) / len(values) if values else 0.0


def solve_linear(matrix, vector):
    size = len(vector)
    augmented = [list(map(float, matrix[index])) + [float(vector[index])] for index in range(size)]
    for column in range(size):
        pivot = max(range(column, size), key=lambda index: abs(augmented[index][column]))
        if abs(augmented[pivot][column]) < 1e-12:
            augmented[pivot][column] = 1e-12
        augmented[column], augmented[pivot] = augmented[pivot], augmented[column]
        divisor = augmented[column][column]
        augmented[column] = [value / divisor for value in augmented[column]]
        for row_index in range(size):
            if row_index == column:
                continue
            factor = augmented[row_index][column]
            if factor:
                augmented[row_index] = [
                    value - factor * pivot_value
                    for value, pivot_value in zip(augmented[row_index], augmented[column])
                ]
    return [augmented[index][-1] for index in range(size)]


def fit_ridge(features, targets, alpha):
    if len(features) < 2:
        return None
    width = len(features[0])
    means = [mean([row[column] for row in features]) for column in range(width)]
    scales = []
    for column in range(width):
        variance = mean([(row[column] - means[column]) ** 2 for row in features])
        scales.append(math.sqrt(variance) or 1.0)
    design = [[1.0] + [(row[column] - means[column]) / scales[column] for column in range(width)] for row in features]
    size = width + 1
    gram = [[0.0 for _ in range(size)] for _ in range(size)]
    rhs = [0.0 for _ in range(size)]
    for row, target in zip(design, targets):
        for left in range(size):
            rhs[left] += row[left] * target
            for right in range(size):
                gram[left][right] += row[left] * row[right]
    for diagonal in range(1, size):
        gram[diagonal][diagonal] += alpha
    return {"means": means, "scales": scales, "weights": solve_linear(gram, rhs)}


def predict(model, features):
    if model is None:
        return None
    standardized = [(value - average) / scale for value, average, scale in zip(features, model["means"], model["scales"])]
    return max(0.0, model["weights"][0] + sum(weight * value for weight, value in zip(model["weights"][1:], standardized)))


def metric(actuals, estimates):
    pairs = [(actual, estimate) for actual, estimate in zip(actuals, estimates) if actual is not None and estimate is not None]
    if not pairs:
        return {"count": 0, "mae": None, "rmse": None, "bias": None}
    errors = [actual - estimate for actual, estimate in pairs]
    return {
        "count": len(pairs),
        "mae": round(mean([abs(error) for error in errors]), 4),
        "rmse": round(math.sqrt(mean([error * error for error in errors])), 4),
        "bias": round(mean(errors), 4),
    }


def chronological_folds(rows, minimum_train_groups, minimum_validation_groups, fold_count, holdout_fraction):
    ordered = sorted(rows, key=lambda row: (row.get("scheduledAt") or "", row.get("replayId") or ""))
    groups = []
    for row in ordered:
        group = row.get("scheduledAt")
        if group not in groups:
            groups.append(group)
    if len(groups) < minimum_train_groups + minimum_validation_groups:
        return []
    validation_size = max(minimum_validation_groups, math.ceil(len(groups) * holdout_fraction))
    validation_size = min(validation_size, len(groups) - minimum_train_groups)
    available = len(groups) - minimum_train_groups - validation_size + 1
    step = 1 if fold_count <= 1 else max(1, math.ceil(max(0, available - 1) / max(1, fold_count - 1)))
    starts = [minimum_train_groups] if fold_count <= 1 else list(range(minimum_train_groups, len(groups) - validation_size + 1, step))[-fold_count:]
    result = []
    for index, start in enumerate(starts, 1):
        train_groups = set(groups[:start])
        validation_groups = set(groups[start:start + validation_size])
        train = [row for row in ordered if row.get("scheduledAt") in train_groups]
        validation = [row for row in ordered if row.get("scheduledAt") in validation_groups]
        if train and validation:
            result.append({"fold": index, "train": train, "validation": validation,
                           "max_train_time": max(row.get("scheduledAt") for row in train),
                           "min_validation_time": min(row.get("scheduledAt") for row in validation)})
    return result


def evaluate(train, validation, names, alpha):
    metrics = {}
    for key in TARGETS:
        pairs = [(feature_vector(row, names), target_value(row, key)) for row in train if target_value(row, key) is not None]
        model = fit_ridge([item[0] for item in pairs], [item[1] for item in pairs], alpha)
        challenger = [predict(model, feature_vector(row, names)) for row in validation]
        baseline = [baseline_value(row, key) for row in validation]
        actuals = [target_value(row, key) for row in validation]
        metrics[key] = {"baseline": metric(actuals, baseline), "challenger": metric(actuals, challenger)}
    return metrics


def validate_rows(rows, minimum_rows):
    schema_mismatches = sum(row.get("schemaVersion") != SCHEMA_VERSION for row in rows)
    cutoff_violations = sum(1 for row in rows if timestamp(row.get("cutoffAt")) is None or timestamp(row.get("scheduledAt")) is None
                            or timestamp(row.get("cutoffAt")) >= timestamp(row.get("scheduledAt")))
    duplicate_replay_ids = len(rows) - len({row.get("replayId") for row in rows})
    target_rows = {key: sum(target_value(row, key) is not None for row in rows) for key in TARGETS}
    missing_rows = max(0, minimum_rows - min([len(rows), *target_rows.values()]))
    quality = {"schema_mismatches": schema_mismatches, "cutoff_violations": cutoff_violations,
               "duplicate_replay_ids": duplicate_replay_ids}
    ready = missing_rows == 0 and all(value == 0 for value in quality.values())
    return {"rows": len(rows), "target_rows": target_rows, "missing_rows": missing_rows,
            "quality": quality, "ready_for_training": ready}


def train_report(rows, args):
    gate = validate_rows(rows, args.minimum_rows)
    names = feature_names(rows)
    folds = []
    for fold in chronological_folds(rows, args.minimum_train_groups, args.minimum_validation_groups,
                                     args.walk_forward_folds, args.holdout_fraction):
        folds.append({"fold": fold["fold"], "train_rows": len(fold["train"]), "validation_rows": len(fold["validation"]),
                      "max_train_time": fold["max_train_time"], "min_validation_time": fold["min_validation_time"],
                      "metrics": evaluate(fold["train"], fold["validation"], names, args.alpha)})
    metrics = folds[-1]["metrics"] if folds else {key: {"baseline": metric([], []), "challenger": metric([], [])} for key in TARGETS}
    artifacts = {}
    for key in TARGETS:
        pairs = [(feature_vector(row, names), target_value(row, key)) for row in rows if target_value(row, key) is not None]
        artifacts[key] = fit_ridge([item[0] for item in pairs], [item[1] for item in pairs], args.alpha)
    report = {
        "schema_version": SCHEMA_VERSION,
        "model": {"name": MODEL_NAME, "version": MODEL_VERSION, "alpha": args.alpha, "features": names},
        "rows": len(rows), "ready_for_training": gate["ready_for_training"], "training_gate": gate,
        "metrics": metrics, "folds": folds,
        "leakage_checks": {
            "walk_forward": all(fold["max_train_time"] < fold["min_validation_time"] for fold in folds),
            "target_cutoffs": all(timestamp(row.get("cutoffAt")) < timestamp(row.get("scheduledAt")) for row in rows),
            "fold_count": len(folds),
        },
        "promotion": {"eligible": False, "reasons": ["football challenger is research-only until availability and production prediction routes exist"]},
    }
    return report, artifacts


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--model-output", type=Path)
    parser.add_argument("--minimum-rows", type=int, default=50)
    parser.add_argument("--minimum-train-groups", type=int, default=3)
    parser.add_argument("--minimum-validation-groups", type=int, default=3)
    parser.add_argument("--walk-forward-folds", type=int, default=3)
    parser.add_argument("--holdout-fraction", type=float, default=0.2)
    parser.add_argument("--alpha", type=float, default=10.0)
    parser.add_argument("--strict", action="store_true", help="exit 2 when the data gate is not ready")
    args = parser.parse_args(argv)
    if args.minimum_rows < 1 or args.minimum_train_groups < 1 or args.minimum_validation_groups < 1 or args.walk_forward_folds < 1:
        parser.error("minimum thresholds must be positive")
    if args.holdout_fraction <= 0 or args.holdout_fraction >= 1 or args.alpha <= 0:
        parser.error("holdout-fraction must be between 0 and 1 and alpha must be positive")
    try:
        report, artifacts = train_report(load_rows(args.input), args)
    except (OSError, ValueError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}))
        return 1
    if args.output:
        write_json(args.output, report)
    if args.model_output:
        write_json(args.model_output, {"schema_version": SCHEMA_VERSION, "model": report["model"], "artifacts": artifacts})
    print(json.dumps(report, separators=(",", ":")))
    return 0 if report["ready_for_training"] or not args.strict else 2


if __name__ == "__main__":
    sys.exit(main())
