#!/usr/bin/env python3
"""Train and evaluate a small, time-safe challenger for rolling-form v5.

The training export is deliberately the interface between Node and Python.  This
script uses only the Python standard library so the learning check can run in a
fresh environment; the model is a regularized linear regression with a fixed,
auditable feature extractor.  It never promotes itself: the report contains a
conservative promotion decision for the Node runner to review.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import math
import sys
from pathlib import Path

from challenger_features import feature_vector, market_feature_names, stable_feature_vectors

try:
    from ridge_numpy import fit_ridge_numpy
except ImportError:  # Keep the learning handoff dependency-free on clean installs.
    fit_ridge_numpy = None

SCHEMA_VERSION = 4
MODEL_NAME = "ridge-residual-challenger"
MODEL_VERSION = "0.5"
STAT_KEYS = ("minutes", "points", "rebounds", "assists", "threes", "turnovers", "blocks", "pointsRebounds", "pointsAssists", "pra", "assistsRebounds", "stealsBlocks", "firstQuarterPoints", "personalFouls")
PRODUCTION_KEYS = tuple(key for key in STAT_KEYS if key != "minutes")
REQUIRED_STAT_KEYS = ("minutes", "points", "rebounds", "assists", "threes", "pra")

def number(value):
    try:
        if value in (None, ""):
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


def mean(values, default=0.0):
    clean = [value for value in values if value is not None]
    return sum(clean) / len(clean) if clean else default


def standard_deviation(values, default=0.0):
    clean = [value for value in values if value is not None]
    if len(clean) < 2:
        return default
    average = mean(clean)
    return math.sqrt(sum((value - average) ** 2 for value in clean) / len(clean))


def parse_json(value, fallback):
    try:
        return json.loads(value) if value else fallback
    except (TypeError, json.JSONDecodeError):
        return fallback


def csv_row(row):
    production = {}
    for key in PRODUCTION_KEYS:
        production[key] = {
            "estimate": number(row.get(f"{key}Estimate")),
            "lower": number(row.get(f"{key}Lower")),
            "upper": number(row.get(f"{key}Upper")),
        }
    actual_columns = {
        "minutes": "actualMinutes",
        "points": "actualPoints",
        "rebounds": "actualRebounds",
        "assists": "actualAssists",
        "threes": "actualThrees",
        "turnovers": "actualTurnovers",
        "blocks": "actualBlocks",
        "pointsRebounds": "actualPointsRebounds",
        "pointsAssists": "actualPointsAssists",
        "pra": "actualPra",
        "assistsRebounds": "actualAssistsRebounds",
        "stealsBlocks": "actualStealsBlocks",
        "firstQuarterPoints": "actualFirstQuarterPoints",
        "personalFouls": "actualPersonalFouls",
    }
    actual = {key: number(row.get(column)) for key, column in actual_columns.items()}
    return {
        "schemaVersion": int(row.get("schemaVersion") or 0),
        "predictionId": row.get("predictionId"),
        "runId": row.get("runId"),
        "gameId": row.get("gameId"),
        "playerId": row.get("playerId"),
        "playerName": row.get("playerName"),
        "sport": row.get("sport"),
        "league": row.get("league"),
        "season": row.get("season"),
        "scheduledAt": row.get("scheduledAt"),
        "cutoffAt": row.get("cutoffAt"),
        "modelName": row.get("modelName"),
        "modelVersion": row.get("modelVersion"),
        "featureSnapshot": parse_json(row.get("featureSnapshotJson"), {}),
        "forecast": {
            "minutes": {"estimate": number(row.get("minutesEstimate")), "lower": number(row.get("minutesLower")), "upper": number(row.get("minutesUpper"))},
            "production": production,
            "probabilities": {"confidence": number(row.get("confidence"))},
        },
        "actual": actual,
        "actualRecordedAt": row.get("actualRecordedAt"),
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


def actual_played(row):
    actual = row.get("actual") or {}
    return actual.get("played") is not False and actual.get("status") != "did-not-play"


def validation_report(rows, minimum_rows):
    usable = [row for row in rows if actual_played(row)]
    stat_rows = {
        key: sum(number((row.get("actual") or {}).get(key)) is not None for row in usable)
        for key in STAT_KEYS
    }
    ids = [row.get("predictionId") for row in usable]
    duplicate_ids = len(ids) - len(set(ids))
    outcomes = [(row.get("playerId"), row.get("gameId")) for row in usable]
    duplicate_player_games = len(outcomes) - len(set(outcomes))
    cutoff_violations = sum(
        1 for row in usable
        if timestamp(row.get("cutoffAt")) is None
        or timestamp(row.get("scheduledAt")) is None
        or timestamp(row.get("cutoffAt")) >= timestamp(row.get("scheduledAt"))
    )
    missing_rows = max(0, minimum_rows - min([len(usable), *(stat_rows[key] for key in REQUIRED_STAT_KEYS)]))
    return {
        "rows": len(usable),
        "stat_rows": stat_rows,
        "missing_rows": missing_rows,
        "quality": {"duplicate_prediction_ids": duplicate_ids, "duplicate_player_games": duplicate_player_games,
                    "cutoff_violations": cutoff_violations},
        "ready_for_training": missing_rows == 0 and duplicate_ids == 0 and duplicate_player_games == 0 and cutoff_violations == 0,
    }


def target_value(row, key):
    return number((row.get("actual") or {}).get(key))


def forecast_value(row, key):
    forecast = row.get("forecast") or {}
    return number((forecast.get("minutes") if key == "minutes" else (forecast.get("production") or {}).get(key) or {}).get("estimate"))


def forecast_interval(row, key):
    forecast = row.get("forecast") or {}
    value = forecast.get("minutes") if key == "minutes" else (forecast.get("production") or {}).get(key)
    value = value or {}
    return number(value.get("lower")), number(value.get("upper"))


def solve_linear(matrix, vector):
    """Solve a small regularized system with pivoted Gauss-Jordan elimination."""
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
    if any(len(row) != width for row in features):
        raise ValueError("all training feature rows must have the same width")
    if fit_ridge_numpy is not None:
        fast = fit_ridge_numpy(features, targets, alpha)
        if fast is not None:
            return fast
    means = [mean([row[column] for row in features]) for column in range(width)]
    scales = [standard_deviation([row[column] for row in features], 1.0) or 1.0 for column in range(width)]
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
    if len(features) != len(model["means"]):
        raise ValueError("prediction feature width does not match the trained model")
    standardized = [(value - mean_value) / scale for value, mean_value, scale in zip(features, model["means"], model["scales"])]
    estimate = model["weights"][0] + sum(weight * value for weight, value in zip(model["weights"][1:], standardized))
    return max(0.0, estimate)


def metric(actuals, estimates, lowers=None, uppers=None):
    count = len(actuals)
    lowers = list(lowers) if lowers is not None else [None] * count
    uppers = list(uppers) if uppers is not None else [None] * count
    # Filter whole rows so each bound stays paired with its own actual and estimate.
    rows = [(actual, estimate, lower, upper) for actual, estimate, lower, upper in zip(actuals, estimates, lowers, uppers)
            if actual is not None and estimate is not None]
    if not rows:
        return {"count": 0, "mae": None, "rmse": None, "bias": None, "interval_coverage": None, "mean_width": None}
    errors = [actual - estimate for actual, estimate, _, _ in rows]
    bounded = [(actual, lower, upper) for actual, _, lower, upper in rows if lower is not None and upper is not None]
    coverage = sum(lower <= actual <= upper for actual, lower, upper in bounded) / len(bounded) if bounded else None
    width = sum(upper - lower for _, lower, upper in bounded) / len(bounded) if bounded else None
    return {
        "count": len(rows),
        "mae": round(sum(abs(error) for error in errors) / len(errors), 4),
        "rmse": round(math.sqrt(sum(error * error for error in errors) / len(errors)), 4),
        "bias": round(sum(errors) / len(errors), 4),
        "interval_coverage": round(coverage, 4) if coverage is not None else None,
        "mean_width": round(width, 4) if width is not None else None,
    }

def information_cutoff(validation):
    """Earliest forecast cutoff among validation rows, as an ISO string."""
    cutoffs = [timestamp(row.get("cutoffAt")) for row in validation]
    cutoffs = [value for value in cutoffs if value is not None]
    return min(cutoffs).isoformat().replace("+00:00", "Z") if cutoffs else None

def known_before(train, cutoff):
    """Keep training rows whose outcome was recorded by the cutoff.

    Ordering by tip-off is not enough: a game that tips earlier the same night
    is usually settled the next morning, after later games were forecast. The
    champion could not see those results, so the challenger must not train on them.
    """
    limit = timestamp(cutoff)
    if limit is None:
        return [], len(train)
    known = [row for row in train if timestamp(row.get("actualRecordedAt")) is not None
             and timestamp(row.get("actualRecordedAt")) <= limit]
    return known, len(train) - len(known)

def max_recorded_at(rows):
    return max((row.get("actualRecordedAt") for row in rows if row.get("actualRecordedAt")), default=None)

def calibration_regressed(baseline_coverage, challenger_coverage, target, tolerance,
                          baseline_width=None, challenger_width=None):
    """True when the challenger's interval is further from the target coverage than the baseline's.

    Comparing raw coverage would reward intervals that are simply wider. Over-coverage
    from a range that is still narrower than the baseline's is sharper, not worse.
    """
    further = abs(challenger_coverage - target) > abs(baseline_coverage - target) + tolerance
    over_covers = challenger_coverage > target
    sharper = baseline_width is not None and challenger_width is not None and challenger_width < baseline_width
    return further and not (over_covers and sharper)

def split_rows(rows, holdout_fraction, minimum_holdout_groups):
    ordered = sorted(rows, key=lambda row: (row.get("scheduledAt") or "", row.get("cutoffAt") or "", row.get("predictionId") or ""))
    groups = []
    for row in ordered:
        key = row.get("scheduledAt")
        if key not in groups:
            groups.append(key)
    requested_holdout = max(minimum_holdout_groups, math.ceil(len(groups) * holdout_fraction))
    holdout_count = min(requested_holdout, max(1, len(groups) - 2))
    train_group_count = max(0, len(groups) - holdout_count)
    train_set = set(groups[:train_group_count])
    train = [row for row in ordered if row.get("scheduledAt") in train_set]
    holdout = [row for row in ordered if row.get("scheduledAt") not in train_set]
    return train, holdout, groups, train_group_count, len(groups) - train_group_count


def walk_forward_splits(rows, holdout_fraction=0.2, minimum_train_groups=3,
                        minimum_validation_groups=2, fold_count=3):
    """Return chronological train/validation folds with no future leakage.

    A fold's training rows are strictly earlier than its validation rows.  The
    grouping key is scheduledAt (a game date/time), so players from one game
    cannot leak into a later validation fold through a neighboring row.
    """
    ordered = sorted(rows, key=lambda row: (row.get("scheduledAt") or "", row.get("predictionId") or ""))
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
    if available <= 0:
        return []
    if fold_count <= 1:
        starts = [minimum_train_groups]
    else:
        step = max(1, math.ceil(max(0, available - 1) / max(1, fold_count - 1)))
        starts = list(range(minimum_train_groups, len(groups) - validation_size + 1, step))[-fold_count:]
    folds = []
    for index, start in enumerate(starts, 1):
        train_groups = set(groups[:start])
        validation_groups = set(groups[start:start + validation_size])
        validation = [row for row in ordered if row.get("scheduledAt") in validation_groups]
        cutoff = information_cutoff(validation)
        train, unknown = known_before([row for row in ordered if row.get("scheduledAt") in train_groups], cutoff)
        if not train or not validation:
            continue
        folds.append({
            "fold": index,
            "train": train,
            "validation": validation,
            "train_groups": len(train_groups),
            "validation_groups": len(validation_groups),
            "max_train_time": max((row.get("scheduledAt") for row in train), default=None),
            "min_validation_time": min((row.get("scheduledAt") for row in validation), default=None),
            "information_cutoff": cutoff,
            "train_rows_unknown_at_cutoff": unknown,
            "max_train_recorded_at": max_recorded_at(train),
        })
    return folds

def bootstrap_delta_ci(actuals, challenger, baseline, groups, samples=1000, seed=17):
    """Game-level bootstrap CI for challenger MAE minus baseline MAE."""
    values = {}
    for actual, candidate, reference, group in zip(actuals, challenger, baseline, groups):
        if actual is None or candidate is None or reference is None:
            continue
        values.setdefault(group or "unknown", {"candidate": [], "reference": []})
        values[group or "unknown"]["candidate"].append(abs(actual - candidate))
        values[group or "unknown"]["reference"].append(abs(actual - reference))
    groups = list(values.values())
    if not groups:
        return {"samples": 0, "delta_mae": None, "lower": None, "upper": None, "unit": "game"}
    import random
    rng = random.Random(seed)
    deltas = []
    for _ in range(max(1, samples)):
        sample = [groups[rng.randrange(len(groups))] for _ in groups]
        candidate_errors = [error for group in sample for error in group["candidate"]]
        reference_errors = [error for group in sample for error in group["reference"]]
        deltas.append(mean(candidate_errors) - mean(reference_errors))
    deltas.sort()
    lower = deltas[max(0, int(len(deltas) * 0.025) - 1)]
    upper = deltas[min(len(deltas) - 1, int(len(deltas) * 0.975))]
    return {"samples": len(deltas), "delta_mae": round(mean(deltas), 4), "lower": round(lower, 4), "upper": round(upper, 4), "unit": "game"}

def fit_residual_model(train_rows, train_features, key, alpha):
    pairs = []
    for features, row in zip(train_features, train_rows):
        actual = target_value(row, key)
        if actual is None:
            continue
        base = forecast_value(row, key)
        if base is None:
            continue
        pairs.append((features, actual - base, actual))
    if len(pairs) >= 2:
        model = fit_ridge([p[0] for p in pairs], [p[1] for p in pairs], max(float(alpha), 250.0))
        return {"mode": "residual", "model": model, "pairs": pairs}
    direct_pairs = [(features, target_value(row, key), target_value(row, key)) for features, row in zip(train_features, train_rows) if target_value(row, key) is not None]
    model = fit_ridge([p[0] for p in direct_pairs], [p[1] for p in direct_pairs], alpha)
    return {"mode": "direct", "model": model, "pairs": direct_pairs}


def predict_stat(fitted, features, baseline_est):
    model = fitted.get("model")
    if model is None:
        return None
    if fitted.get("mode") == "residual" and baseline_est is not None:
        # Unclipped residual added to baseline, clamped >= 0.
        standardized = [(value - mean_value) / scale for value, mean_value, scale in zip(features, model["means"], model["scales"])]
        residual = model["weights"][0] + sum(weight * value for weight, value in zip(model["weights"][1:], standardized))
        return max(0.0, baseline_est + residual)
    return predict(model, features)


def evaluate_fold(train, validation, args):
    feature_names, train_features = stable_feature_vectors(train + validation)
    validation_features = [feature_vector(row, market_feature_names(train + validation))[1] for row in validation]
    result = {}
    for key in STAT_KEYS:
        fitted = fit_residual_model(train, train_features, key, args.alpha)
        baseline = [forecast_value(row, key) for row in validation]
        estimates = [predict_stat(fitted, features, base) for features, base in zip(validation_features, baseline)]
        actuals = [target_value(row, key) for row in validation]
        baseline_intervals = [forecast_interval(row, key) for row in validation]
        residuals = [
            pair[2] - pred
            for pair, pred in zip(fitted["pairs"], [predict_stat(fitted, pair[0], pair[2] - pair[1]) for pair in fitted["pairs"]])
            if pred is not None
        ]
        deviation = max(standard_deviation(residuals, 1.0), 0.5)
        lower = [max(0.0, estimate - 1.25 * max(deviation, abs(estimate or 0) * 0.15, 0.5)) if estimate is not None else None for estimate in estimates]
        upper = [estimate + 1.25 * max(deviation, abs(estimate or 0) * 0.15, 0.5) if estimate is not None else None for estimate in estimates]
        result[key] = {
            "baseline": metric(actuals, baseline, [item[0] for item in baseline_intervals], [item[1] for item in baseline_intervals]),
            "challenger": metric(actuals, estimates, lower, upper),
            "bootstrap": bootstrap_delta_ci(actuals, estimates, baseline, [row.get("gameId") for row in validation], args.bootstrap_samples),
        }
    return result


def train_report(rows, args):
    usable = [row for row in rows if actual_played(row)]
    gate = validation_report(rows, args.minimum_rows)
    scheduled_train, holdout, groups, train_group_count, holdout_group_count = split_rows(usable, args.holdout_fraction, args.minimum_holdout_groups)
    holdout_cutoff = information_cutoff(holdout)
    train, train_unknown_at_cutoff = known_before(scheduled_train, holdout_cutoff)
    feature_names, _ = stable_feature_vectors(usable)
    market_names = market_feature_names(usable)
    train_features = [feature_vector(row, market_names)[1] for row in train]
    holdout_features = [feature_vector(row, market_names)[1] for row in holdout]
    metrics = {}
    artifacts = {}
    for key in STAT_KEYS:
        fitted = fit_residual_model(train, train_features, key, args.alpha)
        baseline = [forecast_value(row, key) for row in holdout]
        estimates = [predict_stat(fitted, features, base) for features, base in zip(holdout_features, baseline)]
        actuals = [target_value(row, key) for row in holdout]
        baseline_intervals = [forecast_interval(row, key) for row in holdout]
        train_predictions = [predict_stat(fitted, pair[0], pair[2] - pair[1]) for pair in fitted["pairs"]]
        residuals = [pair[2] - prediction for pair, prediction in zip(fitted["pairs"], train_predictions) if prediction is not None]
        deviation = max(standard_deviation(residuals, 1.0), 0.5)
        lower = [max(0.0, estimate - 1.25 * max(deviation, abs(estimate or 0) * 0.15, 0.5)) if estimate is not None else None for estimate in estimates]
        upper = [estimate + 1.25 * max(deviation, abs(estimate or 0) * 0.15, 0.5) if estimate is not None else None for estimate in estimates]
        metrics[key] = {
            "baseline": metric(actuals, baseline, [item[0] for item in baseline_intervals], [item[1] for item in baseline_intervals]),
            "challenger": metric(actuals, estimates, lower, upper),
        }
        artifacts[key] = {"mode": fitted["mode"], "model": fitted["model"], "residual_std": round(deviation, 6)}

    folds = []
    for fold in walk_forward_splits(usable, args.holdout_fraction, args.minimum_train_groups,
                                    args.minimum_holdout_groups, args.walk_forward_folds):
        fold_metrics = evaluate_fold(fold["train"], fold["validation"], args)
        folds.append({
            "fold": fold["fold"],
            "train_rows": len(fold["train"]),
            "validation_rows": len(fold["validation"]),
            "train_groups": fold["train_groups"],
            "validation_groups": fold["validation_groups"],
            "max_train_time": fold["max_train_time"],
            "min_validation_time": fold["min_validation_time"],
            "information_cutoff": fold["information_cutoff"],
            "train_rows_unknown_at_cutoff": fold["train_rows_unknown_at_cutoff"],
            "max_train_recorded_at": fold["max_train_recorded_at"],
            "metrics": fold_metrics,
        })

    reasons = []
    if not train:
        reasons.append(f"no training outcome was recorded before the holdout cutoff ({holdout_cutoff}); "
                       "wait for more settled nights so earlier results were known when later games were forecast")
    if not gate["ready_for_training"]:
        reasons.append("training gate is not ready")
    if len(holdout) < args.minimum_holdout_rows:
        reasons.append(f"holdout has {len(holdout)} rows; minimum is {args.minimum_holdout_rows}")
    if holdout_group_count < args.minimum_holdout_groups:
        reasons.append(f"holdout has {holdout_group_count} time groups; minimum is {args.minimum_holdout_groups}")
    for key in STAT_KEYS:
        baseline_metric = metrics[key]["baseline"]
        challenger_metric = metrics[key]["challenger"]
        if baseline_metric["mae"] is None or challenger_metric["mae"] is None:
            if key in REQUIRED_STAT_KEYS:
                reasons.append(f"{key} has no comparable holdout metric")
            continue
        if challenger_metric["mae"] > baseline_metric["mae"]:
            reasons.append(f"challenger MAE is worse for {key}")
        baseline_coverage = baseline_metric["interval_coverage"]
        challenger_coverage = challenger_metric["interval_coverage"]
        if baseline_coverage is not None and challenger_coverage is not None and calibration_regressed(
                baseline_coverage, challenger_coverage, args.target_coverage, args.max_calibration_drop,
                baseline_metric.get("mean_width"), challenger_metric.get("mean_width")):
            reasons.append(f"challenger interval coverage is further from {args.target_coverage:.0%} for {key}")
        fold_key_metrics = [fold["metrics"].get(key) for fold in folds if fold["metrics"].get(key)]
        if fold_key_metrics and any(
            item["challenger"]["mae"] is None or item["baseline"]["mae"] is None
            or item["challenger"]["mae"] > item["baseline"]["mae"]
            for item in fold_key_metrics
        ):
            reasons.append(f"challenger did not improve {key} in every walk-forward fold")

    report = {
        "schema_version": SCHEMA_VERSION,
        "model": {"name": MODEL_NAME, "version": MODEL_VERSION, "alpha": args.alpha, "features": feature_names},
        "rows": len(usable),
        "ready_for_training": gate["ready_for_training"],
        "training_gate": gate,
        "split": {
            "train_rows": len(train),
            "holdout_rows": len(holdout),
            "train_groups": train_group_count,
            "holdout_groups": holdout_group_count,
            "max_train_time": max((row.get("scheduledAt") for row in train), default=None),
            "min_holdout_time": min((row.get("scheduledAt") for row in holdout), default=None),
            "information_cutoff": holdout_cutoff,
            "train_rows_unknown_at_cutoff": train_unknown_at_cutoff,
            "max_train_recorded_at": max_recorded_at(train),
            "target_coverage": args.target_coverage,
        },
        "metrics": metrics,
        "folds": folds,
        "bootstrap": {
            key: [fold["metrics"][key]["bootstrap"] for fold in folds if key in fold["metrics"]]
            for key in STAT_KEYS
        },
        "leakage_checks": {
            "walk_forward": all(
                (fold["max_train_time"] or "") < (fold["min_validation_time"] or "")
                for fold in folds
            ),
            "outcomes_known_at_cutoff": all(
                not fold["max_train_recorded_at"] or timestamp(fold["max_train_recorded_at"]) <= timestamp(fold["information_cutoff"])
                for fold in folds
            ),
            "fold_count": len(folds),
        },
        "promotion": {"eligible": not reasons, "reasons": reasons or ["challenger passed the validation gates"]},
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
    parser.add_argument("--minimum-holdout-rows", type=int, default=20)
    parser.add_argument("--minimum-holdout-groups", type=int, default=3)
    parser.add_argument("--minimum-train-groups", type=int, default=3)
    parser.add_argument("--walk-forward-folds", type=int, default=3)
    parser.add_argument("--bootstrap-samples", type=int, default=1000)
    parser.add_argument("--holdout-fraction", type=float, default=0.2)
    parser.add_argument("--alpha", type=float, default=10.0)
    parser.add_argument("--max-calibration-drop", type=float, default=0.05)
    parser.add_argument("--target-coverage", type=float, default=0.8,
                        help="nominal coverage of the forecast range; the gate compares distance from this target")
    parser.add_argument("--strict", action="store_true", help="exit 2 unless the challenger is eligible for promotion")
    args = parser.parse_args(argv)
    if args.minimum_rows < 1 or args.minimum_holdout_rows < 1 or args.minimum_holdout_groups < 1 or args.minimum_train_groups < 1 or args.walk_forward_folds < 1 or args.bootstrap_samples < 1:
        parser.error("minimum thresholds must be positive")
    if args.holdout_fraction <= 0 or args.holdout_fraction >= 1:
        parser.error("holdout-fraction must be between 0 and 1")
    if args.alpha <= 0 or args.max_calibration_drop < 0:
        parser.error("alpha must be positive and max-calibration-drop cannot be negative")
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
    return 0 if report["promotion"]["eligible"] or not args.strict else 2


if __name__ == "__main__":
    sys.exit(main())
