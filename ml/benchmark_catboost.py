"""Research-only NBA residual benchmark. Never writes production models."""
import argparse
import json
from pathlib import Path

from challenger_features import feature_vector, market_feature_names
from train_challenger import (actual_played, forecast_value, load_rows, metric, target_value,
                              validation_report, walk_forward_splits)


def evaluate(train, validation, regressor):
    markets = market_feature_names(train)

    def examples(rows, key):
        for row in rows:
            base = forecast_value(row, key)
            actual = target_value(row, key)
            if base is not None and actual is not None:
                yield feature_vector(row, markets)[1] + [base], base, actual

    scores = {}
    for key in ("minutes", "points", "assists", "rebounds"):
        fit = list(examples(train, key))
        test = list(examples(validation, key))
        if len(fit) < 50 or not test:
            continue
        model = regressor(iterations=120, depth=5, learning_rate=0.05, random_seed=17,
                          thread_count=2, verbose=False, allow_writing_files=False)
        model.fit([x for x, _, _ in fit], [y - baseline for _, baseline, y in fit])
        features, bases, actuals = zip(*test)
        deltas = model.predict(list(features))
        estimates = [max(0, baseline + float(delta)) for baseline, delta in zip(bases, deltas)]
        scores[key] = {"baseline": metric(actuals, bases), "catboost": metric(actuals, estimates)}
    return scores


def benchmark(rows, regressor=None):
    gate = validation_report(rows, 50)
    result = {"gate": gate, "research_only": True, "folds": []}
    if not gate["ready_for_training"]:
        return result
    for fold in walk_forward_splits([row for row in rows if actual_played(row)]):
        train = fold["train"]
        validation = fold["validation"]
        if len(train) < 50:
            continue
        summary = {key: value for key, value in fold.items() if key not in ("train", "validation")}
        summary.update(train_rows=len(train), validation_rows=len(validation))
        if regressor is not None:
            summary["metrics"] = evaluate(train, validation, regressor)
        result["folds"].append(summary)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    model = None
    if not args.check_only:
        try:
            from catboost import CatBoostRegressor
        except ImportError:
            parser.error("CatBoost is unavailable. Install catboost or use --check-only to inspect folds.")
        model = CatBoostRegressor
    report = benchmark(load_rows(args.input), model)
    print(json.dumps(report, indent=2, allow_nan=False))
    if not report["folds"]:
        raise SystemExit(2)
