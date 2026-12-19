"""Football calibration benchmark over the stacking export.

Reads the JSON lines written by server/football-stacking-export.js and runs ml/market_stacking.py's audit once per
compatible group: one market, source, product, competition and model version. The pre-registered primary test,
fixed in ml/football_primary_test.json, may pool competitions within one market, source, product and model version
(its "pool" list); nothing else is ever pooled. Every per-competition group is exploratory, and their one-sided
p-values are Holm-Bonferroni corrected as one family. Proportional, power and Shin de-vig are all
reported, but only the registered method decides the primary result.

    python3 ml/football_calibration_benchmark.py --input rows.jsonl [--markdown report.md] [--out report.json]

The benchmark reads files only and changes no production weights.
"""

import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ml.market_stacking import POOLABLE, PRIMARY_DEVIG, audit, holm_bonferroni  # noqa: E402

# Values that do not identify a group, as the evaluator treats them; a pooled row must still name its competition.
UNIDENTIFIED = ("", "none", "unspecified", "other", "unknown")
GROUP_KEYS = ("market", "source", "product", "competition", "modelVersion")
METHODS = ("proportional", "power", "shin")
WEIGHTINGS = ("lines", "equalMarkets")
DEFAULT_PRIMARY = Path(__file__).resolve().parent / "football_primary_test.json"


def group_id(group, pooled=()):
    return "|".join("*" if k in pooled else "" if group.get(k) is None else str(group[k]) for k in GROUP_KEYS)


def load_primary(path):
    with Path(path).open() as file:
        primary = json.load(file)
    pooled = primary.setdefault("pool", [])
    if any(field not in POOLABLE for field in pooled):
        raise ValueError(f"only {', '.join(POOLABLE)} can be pooled")
    missing = [k for k in GROUP_KEYS if k not in pooled and not primary.get("group", {}).get(k)]
    if missing:
        raise ValueError(f"primary test is missing {', '.join(missing)}")
    # A registration made after results were seen must look forward only: matches starting before evaluateFrom never
    # count toward it. Required for a pooled test, whose pool was chosen after earlier pooled results were read.
    if primary.get("evaluateFrom") is not None and not stamp_ok(primary["evaluateFrom"]):
        raise ValueError("evaluateFrom must be an ISO timestamp")
    if pooled and primary.get("evaluateFrom") is None:
        raise ValueError("a pooled primary test needs evaluateFrom")
    if primary.get("evaluateFrom") is not None:
        # registeredAt is a date in UTC; the cutoff must fall after that whole day, so nothing seen while registering
        # can count.
        registered = datetime.fromisoformat(str(primary.get("registeredAt"))).replace(tzinfo=timezone.utc)
        cutoff = datetime.fromisoformat(str(primary["evaluateFrom"]).replace("Z", "+00:00"))
        if cutoff.tzinfo is None:
            raise ValueError("evaluateFrom needs a timezone")
        if cutoff < registered + timedelta(days=1):
            raise ValueError("evaluateFrom must be after the day the test was registered")
    if primary.get("devig") != PRIMARY_DEVIG:
        raise ValueError(f"primary de-vig {primary.get('devig')!r} differs from the evaluator's {PRIMARY_DEVIG!r}")
    if primary.get("probability") != "raw":
        raise ValueError("the primary test uses raw model probabilities")
    return primary


def stamp_ok(value):
    try:
        datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def starts_from(row, evaluate_from):
    """Whether everything about the row happened on or after the cutoff: the quote's capture and write, the
    forecast and the kickoff. A quote or forecast stored before the cutoff never counts, even for a later match."""
    if evaluate_from is None:
        return True
    cutoff = datetime.fromisoformat(str(evaluate_from).replace("Z", "+00:00"))
    try:
        times = [datetime.fromisoformat(str(row[k]).replace("Z", "+00:00")) for k in ("captured", "imported", "generated", "start")]
    except (KeyError, TypeError, ValueError):
        return False
    return all(t.tzinfo is not None and t >= cutoff for t in times)


def confirmatory(row):
    """A row the forward-only primary may count: a named competition, a recorded quote write time and a probability
    from the stored forecast, not an assumed import time or pinned distributions. The evaluator's eligible() then enforces
    captured <= imported <= cutoff <= generated < start < settled for every row."""
    return (row.get("importedAtSource") == "imported_at" and row.get("probabilitySource") == "frozen"
            and str(row.get("competition") or "").strip().lower() not in UNIDENTIFIED)


def split_groups(rows):
    groups, skips, provenance = {}, Counter(), {}
    for row in rows:
        if "skip" in row:
            skips[row["skip"]] += 1
            continue
        key = tuple(row.get(k) for k in GROUP_KEYS)
        groups.setdefault(key, []).append(row)
        tally = provenance.setdefault(key, Counter())
        tally["probability:" + str(row.get("probabilitySource"))] += 1
        tally["imported:" + str(row.get("importedAtSource"))] += 1
        tally["settled:" + str(row.get("settledAtSource"))] += 1
    return groups, skips, provenance


def summarize(result):
    """The fields a reader needs from one audit, for every method and weighting."""
    methods = {}
    for method in METHODS:
        per = result.get(method)
        if not per:
            continue
        methods[method] = {
            weighting: dict(
                jointAB=v["jointAB"], marketSlope=v["marketSlope"], dayLower95=v["dayLower95"],
                oneSidedPValue=v.get("oneSidedPValue"), forwardLogLoss=v["forwardLogLoss"],
                forwardDays=v["forwardDays"],
            )
            for weighting, v in per.items() if weighting in WEIGHTINGS
        }
    return dict(eligible=result["counts"].get("eligible", 0), events=result["events"], days=len(result["days"]),
                evidence=result["evidence"], methods=methods)


def in_primary(key, primary):
    pooled = primary.get("pool", [])
    return all(field in pooled or primary["group"].get(field) == value for field, value in zip(GROUP_KEYS, key))


def benchmark(rows, primary):
    groups, skips, provenance = split_groups(rows)
    pooled = tuple(primary.get("pool", []))
    # A pooled or forward-only primary is computed from its own rows; every per-competition group stays exploratory.
    separate = bool(pooled) or primary.get("evaluateFrom") is not None
    entries = []
    for key in sorted(groups, key=lambda g: tuple("" if v is None else str(v) for v in g)):
        group = dict(zip(GROUP_KEYS, key))
        result = audit(groups[key], "football", "raw", market=group["market"])
        summary = summarize(result)
        primary_lines = summary["methods"].get(PRIMARY_DEVIG, {}).get("lines", {})
        # With a pooled primary every per-competition group, its own members included, stays exploratory.
        entries.append(dict(id=group_id(group), group=group, primary=not separate and in_primary(key, primary),
                            provenance=dict(provenance[key]), pValue=primary_lines.get("oneSidedPValue"), **summary))
    exploratory = holm_bonferroni([e for e in entries if not e["primary"]])
    primary_entry = next((e for e in entries if e["primary"]), None)
    if separate:
        members = [key for key in groups if in_primary(key, primary)]
        evaluate_from = primary.get("evaluateFrom")
        candidates = [row for key in members for row in groups[key] if starts_from(row, evaluate_from)]
        primary_rows = [row for row in candidates if confirmatory(row)]
        if primary_rows:
            group = {k: ("*" if k in pooled else primary["group"][k]) for k in GROUP_KEYS}
            # Provenance of the rows the primary actually counts, not of the members' earlier rows.
            tally = split_groups(primary_rows)[2]
            tally = sum(tally.values(), Counter())
            summary = summarize(audit(primary_rows, "football", "raw", market=primary["group"]["market"], pooled=pooled))
            primary_entry = dict(id=group_id(primary["group"], pooled), group=group, primary=True, pooled=list(pooled),
                                 members=len(members), provenance=dict(tally), evaluateFrom=evaluate_from,
                                 beforeEvaluateFrom=sum(len(groups[key]) for key in members) - len(candidates),
                                 notConfirmatory=len(candidates) - len(primary_rows),
                                 pValue=summary["methods"].get(PRIMARY_DEVIG, {}).get("lines", {}).get("oneSidedPValue"),
                                 **summary)
    return dict(
        sport="football",
        probability="raw",
        primaryMethod=PRIMARY_DEVIG,
        primary=dict(registration=primary, result=primary_entry,
                     status=primary_entry["evidence"] if primary_entry else "no-rows"),
        exploratory=exploratory,
        skipped=dict(skips),
        groups=len(entries),
    )


def fmt(value, digits=3):
    return "n/a" if value is None else f"{value:.{digits}f}"


def markdown(report, limit=40):
    reg = report["primary"]["registration"]
    lines = ["# Football calibration benchmark", "",
             f"Primary test (registered {reg['registeredAt']}): {group_id(reg['group'], reg.get('pool', []))}, "
             f"{reg['devig']} de-vig, {reg['probability']} probabilities. Status: {report['primary']['status']}.", ""]
    # The primary group first, then the largest exploratory groups; the JSON report keeps every group.
    exploratory = sorted(report["exploratory"], key=lambda e: (-e["eligible"], e["id"]))
    shown = exploratory[:limit]
    entries = ([report["primary"]["result"]] if report["primary"]["result"] else []) + shown
    lines += ["| Group | Lines | Days | a | b | b lower 95 | Holm p | Forward stack vs market |",
              "|---|---:|---:|---:|---:|---:|---:|---|"]
    for e in entries:
        v = e["methods"].get(report["primaryMethod"], {}).get("lines", {})
        ab = v.get("jointAB") or [None, None]
        fwd = v.get("forwardLogLoss")
        forward = f"{fwd['stack']:.4f} vs {fwd['market']:.4f}" if fwd else "n/a"
        label = ("primary: " if e["primary"] else "") + e["id"]
        lines.append(f"| {label} | {e['eligible']} | {e['days']} | {fmt(ab[0])} | {fmt(ab[1])} | "
                     f"{fmt(v.get('dayLower95'))} | {fmt(e.get('holmAdjustedP'))} | {forward} |")
    if len(exploratory) > len(shown):
        lines += ["", f"{len(exploratory) - len(shown)} smaller exploratory groups are in the JSON report only."]
    lines += ["", "Coefficients use the registered de-vig method and line weighting. p-values and lower bounds need "
              "30 match days; until then they read n/a.", ""]
    return "\n".join(lines)


def write_new(path, text):
    with Path(path).open("x") as file:
        file.write(text)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--input", type=Path, required=True, help="JSON lines from server/football-stacking-export.js")
    parser.add_argument("--primary", type=Path, default=DEFAULT_PRIMARY)
    parser.add_argument("--out", type=Path, help="Write the JSON report to this new file instead of stdout")
    parser.add_argument("--markdown", type=Path, help="Also write a Markdown summary to this new file")
    parser.add_argument("--markdown-limit", type=int, default=40, help="Exploratory groups listed in the summary")
    args = parser.parse_args(argv)
    primary = load_primary(args.primary)
    with args.input.open() as file:
        rows = [json.loads(line) for line in file if line.strip()]
    report = benchmark(rows, primary)
    text = json.dumps(report, indent=2, allow_nan=False)
    if args.out:
        write_new(args.out, text + "\n")
    else:
        print(text)
    if args.markdown:
        write_new(args.markdown, markdown(report, limit=max(0, args.markdown_limit)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
