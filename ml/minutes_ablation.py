"""Offline sequential and leave-one-out basketball minutes ablation.

Reads frozen pregame records (JSONL or read-only SQLite) and compares minutes
MAE and high-minute tail bias across both sequential add-one-in and
leave-one-out (LOO) ablations. Never modifies production weights.
"""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import sqlite3

import numpy as np

from ml.market_stacking import student_t_sf

COMPONENTS = ("prior", "absence", "ot_cap", "tail_reg", "blowout")


def t_crit_95(df):
    """Exact two-sided 95% Student-t critical value for df >= 1."""
    if df < 1:
        raise ValueError("df must be at least 1")
    lo, hi = 0.0, 12.71 if df == 1 else 20.0
    while student_t_sf(hi, df) > 0.025:
        hi *= 2.0
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        if student_t_sf(mid, df) > 0.025:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def reciprocal_weighted_mean(values):
    clean = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    if not clean:
        return None
    weights = [1.0 / (i + 1) for i in range(len(clean))]
    return sum(v * w for v, w in zip(clean, weights)) / sum(weights)


def predict_minutes(record, active_components, regulation_minutes=48.0):
    """Compute minutes prediction with only the specified components enabled."""
    recent = list(record.get("recentMinutes") or [])
    if "ot_cap" in active_components:
        recent = [min(float(v), regulation_minutes) if v is not None else None for v in recent]
    base = reciprocal_weighted_mean(recent)
    if base is None:
        base = float(record.get("priorMinutes") or 0.0) if "prior" in active_components else 0.0
    elif "prior" in active_components:
        prior = record.get("priorMinutes")
        pw = float(record.get("priorWeight") or 0.0)
        if prior is not None and math.isfinite(float(prior)) and pw > 0.0:
            base = base * (1.0 - pw) + float(prior) * pw
    if "absence" in active_components:
        factor = record.get("teammateAbsenceFactor")
        if factor is not None and math.isfinite(float(factor)):
            base *= float(factor)
    if "tail_reg" in active_components and base > 32.0:
        base = 32.0 + 0.70 * (base - 32.0)
    if "blowout" in active_components:
        abs_spread = record.get("absSpread")
        if abs_spread is not None and math.isfinite(float(abs_spread)) and float(abs_spread) >= 8.0:
            if record.get("expectedStarter"):
                base = max(0.0, base - 1.5)
            else:
                base = base + 1.0
    return max(0.0, float(base))


def summarize_bucket(preds, actuals):
    if not len(preds):
        return dict(count=0, mae=None, meanSignedError=None, over5Count=0, under5Count=0)
    err = np.asarray(preds, float) - np.asarray(actuals, float)
    return dict(
        count=int(len(err)),
        mae=round(float(np.mean(np.abs(err))), 4),
        meanSignedError=round(float(np.mean(err)), 4),
        over5Count=int(np.sum(err > 5.0)),
        under5Count=int(np.sum(err < -5.0)),
    )


def evaluate_variant(records, active_components, regulation_minutes=48.0, tail_mask=None):
    preds = np.array([predict_minutes(r, active_components, regulation_minutes) for r in records], float)
    actuals = np.array([float(r["actualMinutes"]) for r in records], float)
    starters = np.array([bool(r.get("expectedStarter")) for r in records], bool)
    high35 = preds >= 35.0 if tail_mask is None else np.asarray(tail_mask, bool)
    return dict(
        components=list(active_components),
        overall=summarize_bucket(preds, actuals),
        starters=summarize_bucket(preds[starters], actuals[starters]),
        bench=summarize_bucket(preds[~starters], actuals[~starters]),
        high35Plus=summarize_bucket(preds[high35], actuals[high35]),
        absErrors=np.abs(preds - actuals),
        preds=preds,
    )


def paired_day_clustered_gain(base_abs_err, cand_abs_err, days, min_days=30):
    """Paired day-clustered 95% CI for MAE gain = mean(|err_base| - |err_cand|)."""
    if min_days < 2:
        raise ValueError("min_days must be at least 2")
    diff = np.asarray(base_abs_err, float) - np.asarray(cand_abs_err, float)
    days_arr = np.asarray(days)
    unique_days = sorted(set(days_arr))
    n_total = len(diff)
    if n_total == 0:
        return dict(meanGain=None, days=0, lower95=None, clearsGate=False)
    mean_gain = float(np.mean(diff))
    if len(unique_days) < min_days:
        return dict(meanGain=round(mean_gain, 4), days=len(unique_days), lower95=None, clearsGate=False)
    # Ratio-type cluster variance for observation-weighted mean difference across days
    day_totals = np.array([np.sum(diff[days_arr == d] - mean_gain) for d in unique_days], float)
    g = len(unique_days)
    var_mean = (g / (g - 1)) * float(np.sum(day_totals ** 2)) / (n_total ** 2)
    se = math.sqrt(max(0.0, var_mean))
    t_crit = t_crit_95(g - 1)
    lower95 = mean_gain - t_crit * se
    return dict(
        meanGain=round(mean_gain, 4),
        days=g,
        lower95=round(lower95, 4),
        clearsGate=bool(lower95 > 0.0),
    )


def run_ablation(records, regulation_minutes=48.0, min_days=30):
    dnp_count = sum(1 for r in records if not r.get("played"))
    eligible = [
        r for r in records
        if r.get("played") and r.get("actualMinutes") is not None
        and math.isfinite(float(r["actualMinutes"])) and r.get("day")
    ]
    if not eligible:
        return dict(
            scoringScope="conditional_on_play",
            excludedDidNotPlay=dnp_count,
            count=0,
            days=0,
            sequential=[],
            leaveOneOut=[],
        )

    days = [r["day"] for r in eligible]
    raw = evaluate_variant(eligible, (), regulation_minutes)
    # Fix the high-minute tail cohort on the baseline (raw_1k) so every variant compares identical players.
    tail_mask = raw["preds"] >= 35.0
    sequential = []
    current = ()
    prev_err = raw["absErrors"]
    sequential.append(dict(
        step="raw_1k",
        metrics={k: raw[k] for k in ("overall", "starters", "bench", "high35Plus")},
        vsRaw1k=paired_day_clustered_gain(raw["absErrors"], raw["absErrors"], days, min_days),
        vsPrevious=None,
    ))
    for comp in COMPONENTS:
        current = current + (comp,)
        res = evaluate_variant(eligible, current, regulation_minutes, tail_mask=tail_mask)
        sequential.append(dict(
            step=f"+{comp}",
            components=list(current),
            metrics={k: res[k] for k in ("overall", "starters", "bench", "high35Plus")},
            vsRaw1k=paired_day_clustered_gain(raw["absErrors"], res["absErrors"], days, min_days),
            vsPrevious=paired_day_clustered_gain(prev_err, res["absErrors"], days, min_days),
        ))
        prev_err = res["absErrors"]

    full = evaluate_variant(eligible, COMPONENTS, regulation_minutes, tail_mask=tail_mask)
    leave_one_out = []
    for comp in COMPONENTS:
        without = tuple(c for c in COMPONENTS if c != comp)
        res = evaluate_variant(eligible, without, regulation_minutes, tail_mask=tail_mask)
        leave_one_out.append(dict(
            dropped=comp,
            metrics={k: res[k] for k in ("overall", "starters", "bench", "high35Plus")},
            gainFromKeeping=paired_day_clustered_gain(res["absErrors"], full["absErrors"], days, min_days),
        ))

    return dict(
        scoringScope="conditional_on_play",
        excludedDidNotPlay=dnp_count,
        count=len(eligible),
        days=len(Counter(days)),
        sequential=sequential,
        leaveOneOut=leave_one_out,
    )


def parse_utc_timestamp(value):
    """Parse an ISO-8601 timestamp string into a UTC-aware datetime."""
    if not value:
        return None
    raw = str(value).strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return None
    return dt.astimezone(timezone.utc)


def _validate_temporal_fields(
    generated_at,
    cutoff_at,
    scheduled_at,
    recent_entries,
    spread_captured_at,
    has_spread,
    prior_as_of=None,
    has_prior=False,
    absence_as_of=None,
    has_absence=False,
):
    """Return UTC-parsed effective as-of time if all feature timestamps were observable when generated."""
    gen_dt = parse_utc_timestamp(generated_at)
    cutoff_dt = parse_utc_timestamp(cutoff_at)
    sched_dt = parse_utc_timestamp(scheduled_at)
    if gen_dt is None or cutoff_dt is None or sched_dt is None:
        return None
    if gen_dt > cutoff_dt or cutoff_dt >= sched_dt:
        return None
    as_of_dt = gen_dt
    for g in recent_entries:
        g_dt = parse_utc_timestamp(g.get("scheduledAt"))
        obs_dt = parse_utc_timestamp(g.get("observedAt"))
        if g_dt is None or obs_dt is None:
            return None
        if g_dt >= as_of_dt or obs_dt > as_of_dt or obs_dt < g_dt:
            return None
    for present, ts in (
        (has_spread, spread_captured_at),
        (has_prior, prior_as_of),
        (has_absence, absence_as_of),
    ):
        if present or ts:
            t_dt = parse_utc_timestamp(ts)
            if t_dt is None or t_dt > as_of_dt:
                return None
    return as_of_dt


def load_jsonl_records(jsonl_path):
    """Load frozen JSONL records enforcing the same pre-generation checks as SQLite."""
    records = []
    with Path(jsonl_path).open() as fh:
        for line in fh:
            if not line.strip():
                continue
            r = json.loads(line)
            recent_entries = r.get("recent")
            if recent_entries is None:
                # Require explicit timestamped entries; raw numeric recentMinutes cannot be verified.
                continue
            has_spread = r.get("absSpread") is not None
            has_prior = r.get("priorMinutes") is not None
            has_absence = r.get("teammateAbsenceFactor") is not None
            if _validate_temporal_fields(
                r.get("generatedAt"),
                r.get("cutoffAt"),
                r.get("scheduledAt"),
                recent_entries,
                r.get("spreadCapturedAt"),
                has_spread,
                prior_as_of=r.get("priorAsOf"),
                has_prior=has_prior,
                absence_as_of=r.get("absenceAsOf"),
                has_absence=has_absence,
            ) is None:
                continue
            rec = dict(r)
            rec["recentMinutes"] = [g.get("minutes") for g in recent_entries]
            records.append(rec)
    return records


def load_nba_records(db_path):
    db = sqlite3.connect(Path(db_path).resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        rows = db.execute("""
            SELECT p.game_id, p.player_id, p.generated_at, p.cutoff_at, p.feature_snapshot_json,
                   p.actual_json, g.scheduled_at
            FROM player_predictions p
            JOIN games g ON g.id = p.game_id
            WHERE g.league = 'NBA' AND g.status = 'final'
              AND p.cutoff_at IS NOT NULL AND p.generated_at IS NOT NULL
              AND julianday(p.generated_at) <= julianday(p.cutoff_at)
              AND julianday(p.cutoff_at) < julianday(g.scheduled_at)
            ORDER BY g.scheduled_at ASC, julianday(p.generated_at) DESC, p.id DESC
        """)
        line_obs_cache = {}

        def _observed_at_for_line(game_id, player_id):
            key = (game_id, player_id)
            if key not in line_obs_cache:
                found = db.execute(
                    "SELECT updated_at FROM player_game_lines WHERE game_id = ? AND player_id = ?",
                    (game_id, player_id),
                ).fetchone()
                line_obs_cache[key] = found["updated_at"] if found else None
            return line_obs_cache[key]

        seen = set()
        records = []
        for row in rows:
            key = (row["game_id"], row["player_id"])
            if key in seen:
                continue
            actual = json.loads(row["actual_json"] or "{}")
            snap = json.loads(row["feature_snapshot_json"] or "{}")
            recent = snap.get("recent") or []
            recent_with_obs = []
            for g in recent:
                obs_at = g.get("observedAt")
                if obs_at is None and g.get("gameId"):
                    obs_at = _observed_at_for_line(g["gameId"], row["player_id"])
                recent_with_obs.append(dict(g, observedAt=obs_at))
            spread_info = (snap.get("gameMarkets") or {}).get("spread") or {}
            prior_info = snap.get("historicalPrior") or {}
            absence_info = snap.get("teammateAbsence") or {}
            if _validate_temporal_fields(
                row["generated_at"],
                row["cutoff_at"],
                row["scheduled_at"],
                recent_with_obs,
                spread_info.get("capturedAt"),
                spread_info.get("absSpread") is not None,
                prior_as_of=prior_info.get("asOf") or prior_info.get("observedAt") or prior_info.get("capturedAt"),
                has_prior=prior_info.get("minutesPerGame") is not None,
                absence_as_of=absence_info.get("asOf") or absence_info.get("observedAt") or absence_info.get("capturedAt"),
                has_absence=absence_info.get("minutesFactor") is not None,
            ) is None:
                continue
            seen.add(key)
            recent_min = [g.get("minutes") for g in recent]
            started_vals = [g.get("started") for g in recent if g.get("started") is not None]
            expected_starter = (sum(1 for s in started_vals if s) / len(started_vals)) >= 0.5 if started_vals else False
            records.append(dict(
                day=str(row["scheduled_at"])[:10],
                played=bool(actual.get("played")),
                actualMinutes=actual.get("minutes"),
                recentMinutes=recent_min,
                expectedStarter=expected_starter,
                priorMinutes=(snap.get("historicalPrior") or {}).get("minutesPerGame"),
                priorWeight=(snap.get("historicalPrior") or {}).get("weight", 0.0),
                teammateAbsenceFactor=(snap.get("teammateAbsence") or {}).get("minutesFactor"),
                absSpread=spread_info.get("absSpread"),
            ))
        return records
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, help="Optional frozen JSONL records")
    parser.add_argument("--db", type=Path, default=Path("data/app.db"))
    parser.add_argument("--regulation-minutes", type=float, default=48.0)
    args = parser.parse_args()
    if args.input:
        recs = load_jsonl_records(args.input)
    else:
        recs = load_nba_records(args.db)
    print(json.dumps(run_ablation(recs, regulation_minutes=args.regulation_minutes), indent=2, allow_nan=False))
