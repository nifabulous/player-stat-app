"""Strict point-in-time multi-provider market benchmark for the 3PM specialist.

Auto-discovers every basketball threes provider in `market_lines`, separates
`sgm` vs `standalone` products, enforces both `captured_at < scheduled_at` and
`imported_at < scheduled_at`, reports exclusion counts, and computes game-day
clustered 95% confidence intervals on log-loss delta vs power de-vigged odds.
"""

from __future__ import annotations

from collections import defaultdict
import math
from pathlib import Path
import sqlite3
from typing import Any

from ml.market_stacking import devig


def _classify_product(payload_product: Any, source_url: Any) -> str:
    prod = str(payload_product or "").strip().lower()
    if prod in ("sgm", "standalone"):
        return prod
    url = str(source_url or "")
    if "/sgm" in url.lower():
        return "sgm"
    return "unspecified"


def _day_clustered_ci95(diffs_by_day: dict[str, list[float]]) -> tuple[float | None, float | None]:
    if not diffs_by_day:
        return None, None
    all_diffs = [d for ds in diffs_by_day.values() for d in ds]
    n = len(all_diffs)
    if n == 0:
        return None, None
    mean_d = sum(all_diffs) / n
    if len(diffs_by_day) < 5:
        return None, None
    k = len(diffs_by_day)
    # Ratio-estimator cluster variance for day-level mean log-loss delta
    var_sum = 0.0
    for ds in diffs_by_day.values():
        s = sum(d - mean_d for d in ds)
        var_sum += s * s
    se = math.sqrt((k / (k - 1)) * var_sum) / n
    return round(mean_d - 1.96 * se, 6), round(mean_d + 1.96 * se, 6)


def _summarize_bucket(mkt_losses: list[float], spec_losses: list[float], diffs_by_day: dict[str, list[float]]) -> dict[str, Any]:
    n = len(mkt_losses)
    if n == 0:
        return {"count": 0, "days": 0, "marketLogLoss": None, "specialistLogLoss": None, "deltaLogLoss": None, "deltaCi95Low": None, "deltaCi95High": None}
    m_ll = sum(mkt_losses) / n
    s_ll = sum(spec_losses) / n
    ci_lo, ci_hi = _day_clustered_ci95(diffs_by_day)
    return {
        "count": n,
        "days": len(diffs_by_day),
        "marketLogLoss": round(m_ll, 6),
        "specialistLogLoss": round(s_ll, 6),
        "deltaLogLoss": round(s_ll - m_ll, 6),
        "deltaCi95Low": ci_lo,
        "deltaCi95High": ci_hi,
    }


def evaluate_all_providers_benchmark(
    db_path: str | Path,
    logs: list[dict[str, Any]],
    *,
    advance_history_fn,
    row_available_at_fn,
    predict_fn,
    opponent_factor_fn,
    log_loss_fn,
    provider: str | None = None,
    prior_attempts: float = 250.0,
    prior_minutes: float = 15.0,
    phi: float = 0.12,
) -> dict[str, Any]:
    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        where_provider = "AND ml.provider = ?" if provider else ""
        params = (provider,) if provider else ()
        raw_rows = con.execute(
            f"""
            SELECT ml.id, ml.provider, ml.game_id,
                   substr(g.scheduled_at, 1, 10) AS day,
                   g.scheduled_at, g.home_team_id, g.away_team_id,
                   ml.player_id, ml.line, ml.over_odds, ml.under_odds,
                   ml.captured_at, ml.imported_at, ml.source_url,
                   json_extract(ml.payload_json, '$.product') AS product,
                   pgl.team_id,
                   CAST(json_extract(pgl.counts_json, '$.tpm') AS REAL) AS actual
            FROM market_lines ml
            JOIN games g ON g.id = ml.game_id
            JOIN player_game_lines pgl
              ON pgl.game_id = ml.game_id AND pgl.player_id = ml.player_id
            WHERE g.sport = 'basketball'
              AND g.league = 'NBA'
              AND g.status = 'final'
              {where_provider}
              AND ml.market = 'threes'
              AND ml.scope = 'player'
              AND ml.over_odds IS NOT NULL
              AND ml.under_odds IS NOT NULL
              AND pgl.played = 1
              AND pgl.minutes > 0
              AND json_extract(pgl.counts_json, '$.tpm') IS NOT NULL
            ORDER BY ml.captured_at ASC, ml.id ASC
            """,
            params,
        ).fetchall()
    finally:
        con.close()

    exclusions = {"postTipoffCaptured": 0, "missingImportedAt": 0, "postTipoffImported": 0, "pushes": 0, "noPriorHistory": 0}
    latest_by_key: dict[tuple[str, str, str, str, float], dict[str, Any]] = {}
    for row in raw_rows:
        d = dict(row)
        sched = str(d["scheduled_at"])
        if str(d["captured_at"] or "") >= sched:
            exclusions["postTipoffCaptured"] += 1
            continue
        if not d["imported_at"]:
            exclusions["missingImportedAt"] += 1
            continue
        if str(d["imported_at"]) >= sched:
            exclusions["postTipoffImported"] += 1
            continue
        if float(d["actual"]) == float(d["line"]):
            exclusions["pushes"] += 1
            continue
        product = _classify_product(d.get("product"), d.get("source_url"))
        d["product_class"] = product
        key = (str(d["provider"]), product, str(d["game_id"]), str(d["player_id"]), float(d["line"]))
        latest_by_key[key] = d

    selected = sorted(latest_by_key.values(), key=lambda r: (str(r["captured_at"]), str(r["game_id"]), str(r["player_id"]), float(r["line"])))
    if not selected:
        return {"count": 0, "days": 0, "providerFilter": provider, "cutoffMode": "quote-captured-at-strict", "exclusions": exclusions, "byProvider": {}, "byProduct": {}, "marketLogLoss": None, "specialistLogLoss": None, "deltaLogLoss": None}

    pending_logs = sorted(logs, key=row_available_at_fn)
    pending_idx = 0
    ready_buffer: list[dict[str, Any]] = []
    player_hist: dict[str, list[dict[str, float]]] = defaultdict(list)
    team_allowed_tpa: dict[str, float] = defaultdict(float)
    team_allowed_games: dict[str, int] = defaultdict(int)
    seen_team_games: set[tuple[str, str]] = set()
    league_tpa = league_tpm = league_min = 0.0
    league_games = 0

    overall_m: list[float] = []
    overall_s: list[float] = []
    overall_d: dict[str, list[float]] = defaultdict(list)
    by_prov: dict[str, tuple[list[float], list[float], dict[str, list[float]]]] = defaultdict(lambda: ([], [], defaultdict(list)))
    by_prod: dict[str, tuple[list[float], list[float], dict[str, list[float]]]] = defaultdict(lambda: ([], [], defaultdict(list)))

    for r in selected:
        day = str(r["day"])
        pending_idx, ready_buffer, d_tpa, d_tpm, d_min, d_games = advance_history_fn(
            day, pending_logs, pending_idx, ready_buffer, player_hist,
            team_allowed_tpa, team_allowed_games, seen_team_games,
            cutoff_ts=str(r["captured_at"]),
        )
        league_tpa += d_tpa
        league_tpm += d_tpm
        league_min += d_min
        league_games += d_games

        hist = player_hist.get(r["player_id"], [])
        if not hist or league_tpa <= 0 or league_min <= 0 or league_games <= 0:
            exclusions["noPriorHistory"] += 1
            continue
        opp_team_id = r["away_team_id"] if r["team_id"] == r["home_team_id"] else r["home_team_id"]
        opp_factor = opponent_factor_fn(
            team_allowed_tpa.get(opp_team_id, 0.0),
            team_allowed_games.get(opp_team_id, 0),
            league_tpa / league_games,
        )
        pred = predict_fn(
            hist,
            league_tpp=league_tpm / league_tpa,
            league_tpa_per_min=league_tpa / league_min,
            league_minutes=league_min / max(1, sum(len(v) for v in player_hist.values())),
            opp_factor=opp_factor,
            line=float(r["line"]),
            prior_attempts=prior_attempts,
            prior_minutes=prior_minutes,
            phi=phi,
        )
        p_mkt = devig(float(r["over_odds"]), float(r["under_odds"]), "power")
        y_over = 1.0 if float(r["actual"]) > float(r["line"]) else 0.0
        non_push = pred["overProbability"] + pred["underProbability"]
        p_spec = (pred["overProbability"] / non_push) if non_push > 0.0 else 0.0
        ll_m = log_loss_fn(y_over, p_mkt)
        ll_s = log_loss_fn(y_over, p_spec)
        diff = ll_s - ll_m

        overall_m.append(ll_m)
        overall_s.append(ll_s)
        overall_d[day].append(diff)
        pm, ps, pd = by_prov[str(r["provider"])]
        pm.append(ll_m); ps.append(ll_s); pd[day].append(diff)
        rm, rs, rd = by_prod[str(r["product_class"])]
        rm.append(ll_m); rs.append(ll_s); rd[day].append(diff)

    summary = _summarize_bucket(overall_m, overall_s, overall_d)
    return {
        **summary,
        "providerFilter": provider,
        "cutoffMode": "quote-captured-at-strict",
        "comparableToStandaloneEvaluation": False,
        "exclusions": exclusions,
        "byProvider": {k: _summarize_bucket(*v) for k, v in sorted(by_prov.items())},
        "byProduct": {k: _summarize_bucket(*v) for k, v in sorted(by_prod.items())},
    }
