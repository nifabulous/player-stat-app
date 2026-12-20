"""Compare exact frozen production 3PM Specialist probabilities against bookmaker lines.

Joins strictly pre-tipoff `agent_runs` (`three-pm-specialist`) projections to
strictly pre-tipoff `market_lines` (`market = 'threes'`, `scope = 'player'`) using
power de-vigged probabilities, and settles against finalized `player_game_lines`.
"""

from __future__ import annotations

import argparse
import json
import math
import sqlite3
from collections import defaultdict
from pathlib import Path
from typing import Any

from ml.market_stacking import devig
from ml.three_pm_benchmark import _classify_product, _day_clustered_ci95
from ml.three_pm_frozen_eval import _parse_utc
from ml.three_pm_specialist import _clamp

LINE_TO_FIELD: dict[float, tuple[int, str]] = {
    0.5: (1, "p1Plus"),
    1.5: (2, "p2Plus"),
    2.5: (3, "p3Plus"),
    3.5: (4, "p4Plus"),
}


def _log_loss(y: float, p: float) -> float:
    pc = _clamp(p, 1e-12, 1.0 - 1e-12)
    return -(y * math.log(pc) + (1.0 - y) * math.log(1.0 - pc))


def _summarize(entries: list[dict[str, Any]], *, include_betting: bool = True) -> dict[str, Any]:
    if not entries:
        return {
            "count": 0,
            "days": 0,
            "marketLogLoss": None,
            "frozenLogLoss": None,
            "deltaLogLoss": None,
            "deltaCi95Low": None,
            "deltaCi95High": None,
            "marketBrier": None,
            "frozenBrier": None,
            "overValueBets": 0,
            "overProfitUnits": 0.0,
            "overSimulatedRoi": None,
        }
    n = len(entries)
    m_ll = sum(e["mLoss"] for e in entries) / n
    f_ll = sum(e["fLoss"] for e in entries) / n
    m_br = sum((e["mProb"] - e["y"]) ** 2 for e in entries) / n
    f_br = sum((e["fProb"] - e["y"]) ** 2 for e in entries) / n
    diffs_by_day: dict[str, list[float]] = defaultdict(list)
    value_bets = 0
    profit = 0.0
    for e in entries:
        diffs_by_day[e["day"]].append(e["fLoss"] - e["mLoss"])
        if include_betting and e["product"] != "sgm" and e["fProb"] * e["overOdds"] > 1.0:
            value_bets += 1
            profit += (e["overOdds"] - 1.0) if e["y"] >= 1.0 else -1.0
    ci_lo, ci_hi = _day_clustered_ci95(diffs_by_day)
    return {
        "count": n,
        "days": len(diffs_by_day),
        "marketLogLoss": round(m_ll, 6),
        "frozenLogLoss": round(f_ll, 6),
        "deltaLogLoss": round(f_ll - m_ll, 6),
        "deltaCi95Low": ci_lo,
        "deltaCi95High": ci_hi,
        "marketBrier": round(m_br, 6),
        "frozenBrier": round(f_br, 6),
        "overValueBets": value_bets,
        "overProfitUnits": round(profit, 4),
        "overSimulatedRoi": round(profit / value_bets, 6) if value_bets > 0 else None,
    }


def evaluate_frozen_against_market(
    db_path: str | Path,
    *,
    season: str = "2026/27",
    agent_version: str | None = None,
    provider: str | None = None,
) -> dict[str, Any]:
    """Compare frozen pre-tipoff 3PM probabilities against closing pre-tipoff market lines."""
    run_clauses = [
        "agent_name = 'three-pm-specialist'",
        "sport = 'basketball'",
        "season = ?",
        "status = 'completed'",
        "completed_at IS NOT NULL",
    ]
    run_params: list[Any] = [season]
    if agent_version is not None:
        run_clauses.append("agent_version = ?")
        run_params.append(str(agent_version))

    mkt_clauses = [
        "g.sport = 'basketball'",
        "g.league = 'NBA'",
        "g.season = ?",
        "ml.market = 'threes'",
        "ml.scope = 'player'",
        "ml.over_odds IS NOT NULL",
        "ml.under_odds IS NOT NULL",
    ]
    mkt_params: list[Any] = [season]
    if provider is not None:
        mkt_clauses.append("ml.provider = ?")
        mkt_params.append(str(provider))

    con = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        games = {
            r["id"]: {"scheduledAt": r["scheduled_at"], "status": r["status"]}
            for r in con.execute(
                "SELECT id, scheduled_at, status FROM games WHERE sport = 'basketball' AND league = 'NBA' AND season = ?",
                (season,),
            ).fetchall()
        }
        run_rows = con.execute(
            f"SELECT id, agent_version, completed_at, result_json FROM agent_runs WHERE {' AND '.join(run_clauses)}",
            run_params,
        ).fetchall()
        mkt_rows = con.execute(
            f"""
            SELECT ml.id, ml.provider, ml.game_id, ml.player_id, ml.line,
                   ml.over_odds, ml.under_odds, ml.captured_at, ml.imported_at, ml.source_url,
                   json_extract(ml.payload_json, '$.product') AS product
            FROM market_lines ml
            JOIN games g ON g.id = ml.game_id
            WHERE {' AND '.join(mkt_clauses)}
            """,
            mkt_params,
        ).fetchall()
        actuals: dict[tuple[str, str], dict[str, Any]] = {}
        for r in con.execute(
            """
            SELECT pgl.game_id, pgl.player_id, pgl.played, pgl.minutes, pgl.counts_json
            FROM player_game_lines pgl
            JOIN games g ON g.id = pgl.game_id
            WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
            """,
            (season,),
        ).fetchall():
            tpm_val: float | None = None
            try:
                counts = json.loads(r["counts_json"] or "{}")
                raw = counts.get("tpm") if isinstance(counts, dict) else None
                if isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw) and raw >= 0:
                    tpm_val = float(raw)
            except (json.JSONDecodeError, TypeError):
                tpm_val = None
            actuals[(r["game_id"], r["player_id"])] = {
                "played": int(r["played"] or 0),
                "minutes": float(r["minutes"] or 0.0),
                "tpm": tpm_val,
            }
    finally:
        con.close()

    # Latest strictly pre-tipoff frozen projection per (game_id, player_id).
    parsed_runs = []
    for run in run_rows:
        cdt = _parse_utc(run["completed_at"])
        if cdt is not None:
            parsed_runs.append((cdt, str(run["id"]), run))
    parsed_runs.sort(key=lambda entry: (entry[0], entry[1]))

    frozen: dict[tuple[str, str], dict[str, Any]] = {}
    for cdt, _, run in parsed_runs:
        try:
            payload = json.loads(run["result_json"] or "{}")
        except json.JSONDecodeError:
            continue
        for item in payload.get("projections") or []:
            gid = item.get("gameId")
            pid = item.get("playerId")
            game = games.get(gid) if gid else None
            sdt = _parse_utc(game["scheduledAt"]) if game else None
            if not gid or not pid or not game or sdt is None or cdt >= sdt:
                continue
            frozen[(gid, pid)] = {
                "agentVersion": str(run["agent_version"]),
                "runId": run["id"],
                "scheduledDay": sdt.date().isoformat(),
                "item": item,
            }

    exclusions = {
        "unsupportedLine": 0,
        "noFrozenForecast": 0,
        "postTipoffCaptured": 0,
        "missingImportedAt": 0,
        "postTipoffImported": 0,
        "invalidOdds": 0,
        "confirmedDnp": 0,
        "missingPlayerGameRecord": 0,
        "malformedOrMissingTpm": 0,
    }

    latest_quotes: dict[tuple[str, str, str, str, float], tuple[Any, str, dict[str, Any]]] = {}
    for q in mkt_rows:
        gid = q["game_id"]
        pid = q["player_id"]
        game = games.get(gid)
        sdt = _parse_utc(game["scheduledAt"]) if game else None
        if not game or sdt is None:
            continue
        line = float(q["line"])
        if line not in LINE_TO_FIELD:
            exclusions["unsupportedLine"] += 1
            continue
        if (gid, pid) not in frozen:
            exclusions["noFrozenForecast"] += 1
            continue
        cap_dt = _parse_utc(q["captured_at"])
        if cap_dt is None or cap_dt >= sdt:
            exclusions["postTipoffCaptured"] += 1
            continue
        imp_dt = _parse_utc(q["imported_at"])
        if imp_dt is None:
            exclusions["missingImportedAt"] += 1
            continue
        if imp_dt >= sdt:
            exclusions["postTipoffImported"] += 1
            continue
        over_odds = float(q["over_odds"])
        under_odds = float(q["under_odds"])
        if not (math.isfinite(over_odds) and math.isfinite(under_odds) and over_odds > 1.0 and under_odds > 1.0):
            exclusions["invalidOdds"] += 1
            continue
        product = _classify_product(q["product"], q["source_url"])
        key = (str(q["provider"]), product, gid, pid, line)
        prev = latest_quotes.get(key)
        if prev is None or (cap_dt, str(q["id"])) > (prev[0], prev[1]):
            latest_quotes[key] = (cap_dt, str(q["id"]), {
                "provider": str(q["provider"]),
                "product": product,
                "gameId": gid,
                "playerId": pid,
                "line": line,
                "overOdds": over_odds,
                "underOdds": under_odds,
            })

    settled: list[dict[str, Any]] = []
    pending_quotes = 0
    by_provider: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_product: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_version: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for _, _, q in latest_quotes.values():
        gid, pid = q["gameId"], q["playerId"]
        if games[gid]["status"] != "final":
            pending_quotes += 1
            continue
        actual = actuals.get((gid, pid))
        if actual is None:
            exclusions["missingPlayerGameRecord"] += 1
            continue
        if actual["played"] != 1 or actual["minutes"] <= 0.0:
            exclusions["confirmedDnp"] += 1
            continue
        if actual["tpm"] is None or not math.isfinite(actual["tpm"]):
            exclusions["malformedOrMissingTpm"] += 1
            continue
        k, field = LINE_TO_FIELD[q["line"]]
        fentry = frozen[(gid, pid)]
        fprob = fentry["item"].get(field)
        if fprob is None or not isinstance(fprob, (int, float)) or not math.isfinite(fprob):
            continue
        fprob_c = float(_clamp(fprob, 0.0, 1.0))
        mprob_tuple = devig(q["overOdds"], q["underOdds"], method="power")
        mprob = float(_clamp(mprob_tuple[0] if isinstance(mprob_tuple, tuple) else mprob_tuple, 0.0, 1.0))
        y = 1.0 if actual["tpm"] >= k else 0.0
        rec = {
            "day": fentry["scheduledDay"],
            "product": q["product"],
            "y": y,
            "mProb": mprob,
            "fProb": fprob_c,
            "mLoss": _log_loss(y, mprob),
            "fLoss": _log_loss(y, fprob_c),
            "overOdds": q["overOdds"],
        }
        # Keep SGM quotes separated so they never contaminate primary non-SGM metrics or ROI.
        if q["product"] != "sgm":
            settled.append(rec)
            by_provider[q["provider"]].append(rec)
            by_version[fentry["agentVersion"]].append(rec)
        by_product[q["product"]].append(rec)

    return {
        "season": season,
        "matchedQuotes": len(latest_quotes),
        "settledQuotes": len(settled),
        "settledStandaloneQuotes": len(by_product["standalone"]),
        "settledUnspecifiedQuotes": len(by_product["unspecified"]),
        "settledSgmQuotes": len(by_product["sgm"]),
        "pendingQuotes": pending_quotes,
        "exclusions": exclusions,
        "overall": _summarize(settled),
        "standalone": _summarize(by_product["standalone"], include_betting=True),
        "unspecified": _summarize(by_product["unspecified"], include_betting=False),
        "byProvider": {k: _summarize(v) for k, v in sorted(by_provider.items())},
        "byProduct": {k: _summarize(v, include_betting=(k == "standalone")) for k, v in sorted(by_product.items())},
        "byVersion": {k: _summarize(v) for k, v in sorted(by_version.items())},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare frozen production 3PM forecasts against bookmaker lines.")
    parser.add_argument("--db", default="data/app.db")
    parser.add_argument("--season", default="2026/27")
    parser.add_argument("--agent-version", default=None)
    parser.add_argument("--provider", default=None)
    args = parser.parse_args()
    print(json.dumps(evaluate_frozen_against_market(
        args.db,
        season=args.season,
        agent_version=args.agent_version,
        provider=args.provider,
    ), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
