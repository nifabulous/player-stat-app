"""Shadow-only chronological benchmark for football team-strength challengers.

Compares Elo, opponent-adjusted xG/goals, and promoted-team prior-anchored
models strictly out-of-sample (updating ratings only after each UTC match day
completes). Never modifies production weights or published predictions.
"""
import argparse
from collections import defaultdict
from datetime import datetime, timezone
import json
import math
from pathlib import Path

import numpy as np


def _utc_instant(raw):
    text = str(raw).strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        return datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        raise ValueError(f"Timestamp requires timezone: {raw!r}")
    return dt.astimezone(timezone.utc)


def _utc_day(raw):
    return _utc_instant(raw).date().isoformat()


def _norm_1x2(p_home, p_draw, p_away):
    eps = 1e-6
    arr = np.clip(np.array([p_home, p_draw, p_away], float), eps, 1.0 - eps)
    return arr / float(np.sum(arr))


def elo_probabilities(r_home, r_away, home_adv=65.0, draw_base=0.26):
    """Map Elo ratings to (p_home, p_draw, p_away)."""
    diff = (r_home + home_adv) - r_away
    exp_home = 1.0 / (1.0 + 10.0 ** (-diff / 400.0))
    # Draw probability peaks when teams are evenly matched and decays smoothly with rating gap.
    p_draw = max(0.08, min(0.35, draw_base * math.exp(-abs(diff) / 420.0)))
    p_home = (1.0 - p_draw) * exp_home
    p_away = (1.0 - p_draw) * (1.0 - exp_home)
    return _norm_1x2(p_home, p_draw, p_away)


def _poisson_pmf(lam, k):
    return math.exp(k * math.log(lam) - lam - math.lgamma(k + 1))


def poisson_1x2(lam_home, lam_away, max_goals=10):
    lh = max(0.1, min(6.0, float(lam_home)))
    la = max(0.1, min(6.0, float(lam_away)))
    # Adapt upper goal cutoff so omitted tail probability is negligible even at high scoring rates.
    max_rate = max(lh, la)
    limit = max(max_goals, int(math.ceil(max_rate + 8.0 * math.sqrt(max_rate))))
    ph_vec = [_poisson_pmf(lh, i) for i in range(limit + 1)]
    pa_vec = [_poisson_pmf(la, j) for j in range(limit + 1)]
    p_home = p_draw = p_away = 0.0
    for i, ph in enumerate(ph_vec):
        for j, pa in enumerate(pa_vec):
            prob = ph * pa
            if i > j:
                p_home += prob
            elif i == j:
                p_draw += prob
            else:
                p_away += prob
    return _norm_1x2(p_home, p_draw, p_away)


def _multiclass_metrics(preds, outcomes):
    if not preds:
        return dict(count=0, logLoss=None, brier=None)
    p = np.vstack(preds)
    y = np.zeros_like(p)
    for idx, outcome in enumerate(outcomes):
        y[idx, outcome] = 1.0
    chosen = np.clip(p[np.arange(len(outcomes)), outcomes], 1e-6, 1.0)
    log_loss = float(-np.mean(np.log(chosen)))
    brier = float(np.mean(np.sum((p - y) ** 2, axis=1)))
    return dict(count=len(outcomes), logLoss=round(log_loss, 6), brier=round(brier, 6))


def _outcome_index(match):
    hs, as_ = match["homeGoals"], match["awayGoals"]
    if hs > as_:
        return 0
    if hs == as_:
        return 1
    return 2


def evaluate_strength_challengers(
    matches,
    *,
    k_factor=20.0,
    home_adv=65.0,
    promoted_elo=1425.0,
    default_elo=1500.0,
    prior_games=6.0,
    league_home_goals=1.55,
    league_away_goals=1.25,
    promoted_attack_prior=0.88,
    promoted_defense_prior=1.12,
):
    """Run chronological day-batched evaluation for Elo and opponent-adjusted challengers."""
    by_day = defaultdict(list)
    updates_skipped_no_obs = 0
    for m in matches:
        if m.get("homeGoals") is None or m.get("awayGoals") is None:
            continue
        kickoff_dt = _utc_instant(m["date"])
        obs_raw = m.get("resultObservedAt")
        available_dt = _utc_instant(obs_raw) if obs_raw else None
        if available_dt is not None and available_dt < kickoff_dt:
            available_dt = None
        day = kickoff_dt.date().isoformat()
        by_day[day].append((kickoff_dt, available_dt, m))

    sorted_days = sorted(by_day.keys())
    elo_ratings = {}
    # Opponent-adjusted cumulative ratios (shrink toward prior_games)
    team_stats = {}
    pending_updates = []

    def get_elo(team_id, promoted=False):
        if team_id not in elo_ratings:
            elo_ratings[team_id] = float(promoted_elo if promoted else default_elo)
        return elo_ratings[team_id]

    def get_opp_state(team_id, promoted=False):
        if team_id not in team_stats:
            att_prior = promoted_attack_prior if promoted else 1.0
            def_prior = promoted_defense_prior if promoted else 1.0
            team_stats[team_id] = dict(att_num=prior_games * att_prior, def_num=prior_games * def_prior, den=prior_games)
        return team_stats[team_id]

    elo_preds, opp_preds, mkt_preds, outcomes = [], [], [], []
    mkt_outcomes = []

    for day in sorted_days:
        day_entries = by_day[day]
        day_cutoff = min(k_dt for k_dt, _, _ in day_entries)
        # 0. Flush only results whose observation time (or conservative lag) is <= earliest kickoff on this day.
        still_pending = []
        for avail_dt, e_delta, o_delta in pending_updates:
            if avail_dt <= day_cutoff:
                for team_id, delta in e_delta.items():
                    elo_ratings[team_id] += delta
                for team_id, (d_att, d_def, d_den) in o_delta.items():
                    team_stats[team_id]["att_num"] += d_att
                    team_stats[team_id]["def_num"] += d_def
                    team_stats[team_id]["den"] += d_den
            else:
                still_pending.append((avail_dt, e_delta, o_delta))
        pending_updates = still_pending

        # 1. Predict all matches on this day using ONLY settled results known before day_cutoff.
        for kickoff_dt, _, m in day_entries:
            h, a = m["homeTeam"], m["awayTeam"]
            rh = get_elo(h, bool(m.get("homePromoted")))
            ra = get_elo(a, bool(m.get("awayPromoted")))
            elo_preds.append(elo_probabilities(rh, ra, home_adv=home_adv))

            sh = get_opp_state(h, bool(m.get("homePromoted")))
            sa = get_opp_state(a, bool(m.get("awayPromoted")))
            att_h, def_h = sh["att_num"] / sh["den"], sh["def_num"] / sh["den"]
            att_a, def_a = sa["att_num"] / sa["den"], sa["def_num"] / sa["den"]
            lam_h = league_home_goals * att_h * def_a
            lam_a = league_away_goals * att_a * def_h
            opp_preds.append(poisson_1x2(lam_h, lam_a))

            out_idx = _outcome_index(m)
            outcomes.append(out_idx)

            odds = m.get("odds1x2")
            odds_ts = m.get("oddsCapturedAt")
            if (
                odds_ts
                and _utc_instant(odds_ts) < kickoff_dt
                and isinstance(odds, (list, tuple))
                and len(odds) == 3
                and all(float(x) > 1.0 for x in odds)
            ):
                inv = np.array([1.0 / float(x) for x in odds], float)
                mkt_preds.append(inv / float(np.sum(inv)))
                mkt_outcomes.append(out_idx)

        # 2. Compute updates from the frozen pre-day snapshot and enqueue only with verified resultObservedAt.
        for _, avail_dt, m in day_entries:
            if avail_dt is None:
                updates_skipped_no_obs += 1
                continue
            h, a = m["homeTeam"], m["awayTeam"]
            hs, as_ = float(m["homeGoals"]), float(m["awayGoals"])
            score_h = 1.0 if hs > as_ else 0.5 if hs == as_ else 0.0
            rh, ra = get_elo(h), get_elo(a)
            ph, pd, _ = elo_probabilities(rh, ra, home_adv=home_adv)
            exp_h = float(ph + 0.5 * pd)
            delta = k_factor * (score_h - exp_h)

            obs_h = float(m["homeXg"]) if m.get("homeXg") is not None else hs
            obs_a = float(m["awayXg"]) if m.get("awayXg") is not None else as_
            sh, sa = get_opp_state(h), get_opp_state(a)
            prev_att_h, prev_def_h = sh["att_num"] / sh["den"], sh["def_num"] / sh["den"]
            prev_att_a, prev_def_a = sa["att_num"] / sa["den"], sa["def_num"] / sa["den"]
            pending_updates.append((
                avail_dt,
                {h: delta, a: -delta},
                {
                    h: (
                        obs_h / max(0.25, league_home_goals * prev_def_a),
                        obs_a / max(0.25, league_away_goals * prev_att_a),
                        1.0,
                    ),
                    a: (
                        obs_a / max(0.25, league_away_goals * prev_def_h),
                        obs_h / max(0.25, league_home_goals * prev_att_h),
                        1.0,
                    ),
                },
            ))

    return dict(
        shadowOnly=True,
        promotionAllowed=False,
        days=len(sorted_days),
        matches=len(outcomes),
        challengers=dict(
            elo=_multiclass_metrics(elo_preds, outcomes),
            opponentAdjusted=_multiclass_metrics(opp_preds, outcomes),
        ),
        marketBenchmark=_multiclass_metrics(mkt_preds, mkt_outcomes),
        updatesSkippedNoObservedAt=updates_skipped_no_obs,
        lastMatchPredictions=dict(
            elo=[round(float(x), 6) for x in elo_preds[-1]] if elo_preds else None,
            opponentAdjusted=[round(float(x), 6) for x in opp_preds[-1]] if opp_preds else None,
        ),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="JSONL of finished matches")
    args = parser.parse_args()
    with args.input.open() as fh:
        rows = [json.loads(line) for line in fh if line.strip()]
    print(json.dumps(evaluate_strength_challengers(rows), indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
