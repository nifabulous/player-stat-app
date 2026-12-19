"""Offline evaluation of frozen two-way forecasts. See ml/market_stacking.md."""
import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import sqlite3

import numpy as np


def stamp(s):
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("timezone required")
    return dt.astimezone(timezone.utc)


def nba_rows(db, market=None, batch_size=250):
    cursor = db.execute("""SELECT p.*,g.scheduled_at,g.league,pr.model_version FROM player_predictions p
            JOIN games g ON g.id=p.game_id
            LEFT JOIN prediction_runs pr ON pr.id=p.run_id
            WHERE g.league='NBA' ORDER BY p.generated_at,p.id""")
    while True:
        predictions = cursor.fetchmany(batch_size)
        if not predictions:
            break
        referenced = []
        quote_ids = set()
        for x in predictions:
            actual = json.loads(x["actual_json"] or "{}")
            markets = json.loads(x["feature_snapshot_json"]).get("markets") or {}
            for mkt, head in markets.items():
                if market and mkt != market:
                    continue
                for option in [head] + (head.get("alternatives") or []):
                    qid = option.get("id")
                    if qid:
                        quote_ids.add(qid)
                    referenced.append((x, actual, mkt, option))
        quotes = {}
        id_list = sorted(quote_ids)
        for i in range(0, len(id_list), 500):
            chunk = id_list[i:i + 500]
            placeholders = ",".join("?" for _ in chunk)
            for q in db.execute(
                f"SELECT id,game_id,player_id,provider,market,line,over_odds,under_odds,source_url,"
                f"payload_json,captured_at,imported_at FROM market_lines WHERE scope='player' AND id IN ({placeholders})",
                chunk,
            ):
                quotes[q["id"]] = q
        for x, actual, mkt, option in referenced:
            q = quotes.get(option.get("id"))
            over, under = option.get("over") or {}, option.get("under") or {}
            if not q or (x["game_id"], x["player_id"], mkt, option.get("line"),
                         over.get("odds"), under.get("odds"), option.get("capturedAt")) != tuple(
                    q[k] for k in ("game_id", "player_id", "market", "line", "over_odds",
                                   "under_odds", "captured_at")):
                yield {"skip": "quoteMismatch"}
                continue
            if over.get("stale") or under.get("stale"):
                yield {"skip": "stale"}
                continue
            url = q["source_url"] or ""
            payload = json.loads(q["payload_json"] or "{}") if q["payload_json"] else {}
            explicit_product = payload.get("product") or option.get("product")
            if explicit_product in ("standalone", "sgm"):
                product = explicit_product
            elif "/sgm" in url:
                product = "sgm"
            elif url:
                product = "other"
            else:
                product = "unspecified"
            yield dict(sport="basketball", competition=x["league"], modelVersion=x["model_version"],
                       event=x["game_id"], entity=x["player_id"],
                       market=mkt, line=q["line"], source=q["provider"],
                       product=product,
                       captured=q["captured_at"], imported=q["imported_at"], cutoff=x["cutoff_at"],
                       generated=x["generated_at"], start=x["scheduled_at"], settled=x["actual_recorded_at"],
                       over=q["over_odds"], under=q["under_odds"], raw=over.get("rawModelProbability"),
                       blended=over.get("modelProbability"), actual=actual.get(mkt) if actual.get("played") else None)


def finite(x):
    return type(x) in (int, float) and math.isfinite(x)


def eligible(rows, sport, probability, market=None):
    seen, counts = {}, Counter()
    for r in rows:
        counts["input"] += 1
        if "skip" in r:
            counts[r["skip"]] += 1
            continue
        if r["sport"] != sport or (market and r["market"] != market):
            counts["outsideScope"] += 1
            continue
        key = tuple(r[k] for k in ("event", "entity", "market", "source", "product", "line"))
        if not all(key[:-1]) or not finite(r["line"]) or r["line"] % 1 != .5:
            counts["invalidIdentityOrLine"] += 1
            continue
        p = r.get(probability)
        if not finite(p) or not 0 <= p <= 1 or not all(finite(r[k]) and r[k] > 1 for k in ("over", "under")):
            counts["missingOrInvalidPriceOrProbability"] += 1
            continue
        captured, imported, cutoff, gen, start = (stamp(r[k]) for k in
            ("captured", "imported", "cutoff", "generated", "start"))
        if not captured <= imported <= cutoff <= gen < start:
            counts["timing"] += 1
            continue
        if not finite(r.get("actual")) or not r.get("settled") or stamp(r["settled"]) <= start:
            counts["missingOutcomeOrSettlement"] += 1
            continue
        if r["actual"] == r["line"]:
            counts["push"] += 1
            continue
        if key in seen:
            counts["repeated"] += 1
            if seen[key][0] <= gen:
                continue
        seen[key] = (gen, start, r)
    result = [
        dict(r, p=r[probability], day=start.date().isoformat(),
             time=gen.timestamp(), known=stamp(r["settled"]).timestamp())
        for gen, start, r in seen.values()
    ]
    counts["eligible"] = len(result)
    return result, counts


def devig(over, under, method):
    a, b = 1 / np.asarray(over, float), 1 / np.asarray(under, float)
    if method == "proportional":
        return a / (a + b)
    if method == "shin":
        return (1 + a - b) / 2  # Shin equals additive for binary markets.
    if method != "power":
        raise ValueError(method)
    low = np.zeros_like(a)
    high = np.log(.5) / np.log(np.maximum(a, b))
    for _ in range(55):
        k = (low + high) / 2
        short = a**k + b**k > 1
        low, high = np.where(short, k, low), np.where(short, high, k)
    return a**k


def logit(p):
    p = np.clip(p, .0001, .9999)
    return np.log(p / (1 - p))


def fit(X, y, w):
    beta = np.zeros(X.shape[1])
    for _ in range(50):
        p = 1 / (1 + np.exp(-np.clip(X @ beta, -40, 40)))
        h = X.T @ ((w * p * (1 - p))[:, None] * X)
        if np.linalg.cond(h) > 1e10:
            return None
        delta = np.linalg.solve(h, X.T @ (w * (y - p)))
        beta += delta
        if max(abs(delta)) < 1e-9:
            return beta, np.linalg.inv(h), (w * (y - p))[:, None] * X
    return None


PRIMARY_DEVIG = "power"
PRIMARY_PROBABILITY = "raw"


def _betacf(a, b, x):
    """Continued fraction for regularized incomplete beta (Numerical Recipes / Lentz)."""
    qab, qap, qam = a + b, a + 1.0, a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < 1e-30:
        d = 1e-30
    d = 1.0 / d
    h = d
    for m in range(1, 201):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < 1e-30:
            d = 1e-30
        c = 1.0 + aa / c
        if abs(c) < 1e-30:
            c = 1e-30
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < 1e-30:
            d = 1e-30
        c = 1.0 + aa / c
        if abs(c) < 1e-30:
            c = 1e-30
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-12:
            break
    return h


def _betai(a, b, x):
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    bt = math.exp(
        math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
        + a * math.log(x) + b * math.log(1.0 - x)
    )
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def student_t_sf(t_stat, df):
    """Exact one-sided Student-t survival probability P(T >= t_stat) for df > 0."""
    x = df / (df + t_stat * t_stat)
    tail = 0.5 * _betai(0.5 * df, 0.5, x)
    return float(tail if t_stat >= 0.0 else 1.0 - tail)


def clustered_stats(model, days):
    unique = sorted(set(days))
    if len(unique) < 30 or model is None:
        return None, None
    beta, inv, score = model
    z = np.array([score[days == d].sum(axis=0) for d in unique])
    cov = inv @ z.T @ z @ inv * len(unique) / (len(unique) - 1)
    if cov[1, 1] <= 0:
        return None, None
    se = math.sqrt(cov[1, 1])
    lower95 = float(beta[1] - 2.046 * se)  # conservative t(29)
    t_stat = float(beta[1] / se)
    one_sided_p = student_t_sf(t_stat, len(unique) - 1)
    return lower95, one_sided_p


def clustered_lower(model, days):
    lower95, _ = clustered_stats(model, days)
    return lower95


def holm_bonferroni(items, alpha=0.05):
    """Apply Holm-Bonferroni step-down correction to exploratory {id, pValue} entries."""
    out = [dict(item, holmAdjustedP=None, holmSignificant=False) for item in items]
    valid = [(idx, item["pValue"]) for idx, item in enumerate(out)
             if finite(item.get("pValue")) and 0 <= item["pValue"] <= 1]
    if not valid:
        return out
    valid.sort(key=lambda pair: pair[1])
    m = len(valid)
    running_max = 0.0
    for rank, (idx, pval) in enumerate(valid):
        adjusted = min(1.0, (m - rank) * pval)
        running_max = max(running_max, adjusted)
        out[idx]["holmAdjustedP"] = running_max
    for rank, (idx, _) in enumerate(valid):
        if out[idx]["holmAdjustedP"] <= alpha:
            out[idx]["holmSignificant"] = True
        else:
            break
    return out


def evaluate(rows, method, balanced):
    # One over per line is exactly equivalent to both complementary sides without an intercept.
    days = np.array([r["day"] for r in rows])
    known = np.array([r["known"] for r in rows])
    times = np.array([r["time"] for r in rows])
    keys = [(r["event"], r["entity"], r["market"]) for r in rows]
    sizes = Counter(keys)
    w = np.array([1 / sizes[k] if balanced else 1. for k in keys])
    y = np.array([r["actual"] > r["line"] for r in rows], float)
    fair = devig([r["over"] for r in rows], [r["under"] for r in rows], method)
    X = np.column_stack([logit(fair), logit([r["p"] for r in rows])])
    base = fit(X[:, :1], y, w)
    both = fit(X, y, w)
    losses, skipped = [], []
    def weights_for(mask):
        if not balanced:
            return np.ones(int(np.sum(mask)), float)
        subset_keys = [keys[i] for i in np.flatnonzero(mask)]
        subset_sizes = Counter(subset_keys)
        return np.array([1 / subset_sizes[k] for k in subset_keys], float)

    for d in sorted(set(days))[1:]:
        test = days == d
        train = (days < d) & (known < times[test].min())
        if not train.any():
            skipped.append(d)
            continue
        w_train = weights_for(train)
        w_test = weights_for(test)
        a = fit(X[train, :1], y[train], w_train)
        ab = fit(X[train], y[train], w_train)
        if a is None or ab is None:
            skipped.append(d)
            continue
        z = np.column_stack([X[test, 0], X[test, 0] * a[0][0], X[test] @ ab[0]])
        losses.append((w_test, np.logaddexp(0, z) - y[test, None] * z))
    forward = None
    if losses:
        weights, values = zip(*losses)
        forward = dict(zip(("market", "scaledMarket", "stack"),
                           np.average(np.vstack(values), axis=0, weights=np.concatenate(weights)).tolist()))
    lower95, one_sided_p = clustered_stats(both, days)
    return dict(marketSlope=float(base[0][0]) if base else None,
                jointAB=both[0].tolist() if both else None,
                dayLower95=lower95, oneSidedPValue=one_sided_p,
                forwardLogLoss=forward,
                forwardDays=len(losses), skippedDays=skipped)


POOLABLE = ("competition",)


def audit(rows, sport, probability, market=None, pooled=()):
    """pooled names group fields a pre-registered test may span (only competition): rows must still identify their
    competition, but several competitions with one market, source, product and model version count as one group.
    Day clustering already absorbs what the competitions of one day share."""
    pooled = tuple(pooled)
    if any(field not in POOLABLE for field in pooled):
        raise ValueError(f"only {', '.join(POOLABLE)} can be pooled")
    data, counts = eligible(rows, sport, probability, market)
    days = Counter(x["day"] for x in data)
    groups = sorted(
        {(x["market"], x["source"], x["product"], x.get("competition"), x.get("modelVersion")) for x in data},
        key=lambda g: tuple("" if v is None else str(v) for v in g),
    )
    identities = {(m, s, p, None if "competition" in pooled else c, mv) for m, s, p, c, mv in groups}
    mixed_groups = len(identities) > 1
    sentinels = (None, "", "unspecified", "other", "unknown")
    missing_group_identity = any(
        s in sentinels or p in sentinels or c in sentinels or mv in sentinels
        for _, s, p, c, mv in groups
    )
    result = dict(
        sport=sport,
        probability=probability,
        primaryMethod=PRIMARY_DEVIG,
        counts=counts,
        days=days,
        events=len({x["event"] for x in data}),
        groups=[dict(market=m, source=s, product=p, competition=c, modelVersion=mv) for m, s, p, c, mv in groups],
        pooled=list(pooled),
        mixedGroups=mixed_groups,
        missingGroupIdentity=missing_group_identity,
        evidence=("pooled_diagnostic_only" if mixed_groups
                  else "missing_group_identity" if missing_group_identity
                  else "insufficient"),
    )
    if not data:
        return result
    for method in ("proportional", "power", "shin"):
        result[method] = {name: evaluate(data, method, balanced)
                          for name, balanced in (("lines", False), ("equalMarkets", True))}
    if not mixed_groups and not missing_group_identity and probability == PRIMARY_PROBABILITY and len(days) >= 30:
        def passes(v):
            f = v["forwardLogLoss"]
            return (v["dayLower95"] is not None and v["dayLower95"] > 0 and f
                    and v["forwardDays"] >= 20 and f["stack"] < min(f["market"], f["scaledMarket"]))
        result["evidence"] = ("review" if all(passes(v) for v in result[PRIMARY_DEVIG].values())
                              else "not demonstrated")
    return result


def audit_subgroups(rows, sport, probability=PRIMARY_PROBABILITY, alpha=0.05):
    """Evaluate exploratory subgroups with Holm-Bonferroni correction across the family."""
    data, counts = eligible(rows, sport, probability, None)
    by_group = {}
    for row in data:
        key = (row["market"], row["source"], row["product"], row.get("competition"), row.get("modelVersion"))
        by_group.setdefault(key, []).append(row)
    exploratory = []
    for key in sorted(by_group, key=lambda g: tuple("" if v is None else str(v) for v in g)):
        m, s, p, c, mv = key
        sub = audit(by_group[key], sport, probability, market=m)
        primary_eval = sub.get(PRIMARY_DEVIG, {}).get("lines", {})
        exploratory.append(dict(
            id=f"{m}|{s}|{p}|{c}|{mv}",
            exploratory=True,
            group=dict(market=m, source=s, product=p, competition=c, modelVersion=mv),
            events=sub["events"],
            days=len(sub["days"]),
            pValue=primary_eval.get("oneSidedPValue"),
            dayLower95=primary_eval.get("dayLower95"),
            forwardLogLoss=primary_eval.get("forwardLogLoss"),
        ))
    return dict(
        sport=sport,
        probability=probability,
        primaryMethod=PRIMARY_DEVIG,
        counts=counts,
        exploratorySubgroups=holm_bonferroni(exploratory, alpha=alpha),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sport", choices=["football", "basketball"], required=True)
    parser.add_argument("--probability", choices=["raw", "blended"], default="raw")
    parser.add_argument("--market")
    parser.add_argument("--pool", action="append", choices=list(POOLABLE), default=[],
                        help="Group field a pre-registered test may span, such as competition")
    parser.add_argument("--input", type=Path, help="Frozen paired quotes in JSONL format")
    parser.add_argument("--db", type=Path, default=Path("data/app.db"))
    args = parser.parse_args()
    if args.input:
        with args.input.open() as file:
            output = audit(map(json.loads, file), args.sport, args.probability, args.market, pooled=args.pool)
    elif args.sport == "basketball":
        db = sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)
        db.row_factory = sqlite3.Row
        output = audit(nba_rows(db, args.market), args.sport, args.probability, args.market)
        db.close()
    else:
        parser.error("Football needs --input with frozen pregame probabilities and paired prices")
    print(json.dumps(output, indent=2, allow_nan=False))
