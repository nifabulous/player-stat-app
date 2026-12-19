"""Football calibration benchmark over the stacking export.

Reads the JSON lines written by server/football-stacking-export.js and runs ml/market_stacking.py's audit once per
compatible group: one market, source, product, competition and model version. Groups are never pooled. One group,
fixed in ml/football_primary_test.json, is the pre-registered primary test; every other group is exploratory, and
their one-sided p-values are Holm-Bonferroni corrected as one family. Proportional, power and Shin de-vig are all
reported, but only the registered method decides the primary result.

    python3 ml/football_calibration_benchmark.py --input rows.jsonl [--markdown report.md] [--out report.json]

The benchmark reads files only and changes no production weights.
"""

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ml.market_stacking import PRIMARY_DEVIG, audit, holm_bonferroni  # noqa: E402

GROUP_KEYS = ("market", "source", "product", "competition", "modelVersion")
METHODS = ("proportional", "power", "shin")
WEIGHTINGS = ("lines", "equalMarkets")
DEFAULT_PRIMARY = Path(__file__).resolve().parent / "football_primary_test.json"


def group_id(group):
    return "|".join("" if group.get(k) is None else str(group[k]) for k in GROUP_KEYS)


def load_primary(path):
    with Path(path).open() as file:
        primary = json.load(file)
    missing = [k for k in GROUP_KEYS if not primary.get("group", {}).get(k)]
    if missing:
        raise ValueError(f"primary test is missing {', '.join(missing)}")
    if primary.get("devig") != PRIMARY_DEVIG:
        raise ValueError(f"primary de-vig {primary.get('devig')!r} differs from the evaluator's {PRIMARY_DEVIG!r}")
    if primary.get("probability") != "raw":
        raise ValueError("the primary test uses raw model probabilities")
    return primary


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


def benchmark(rows, primary):
    groups, skips, provenance = split_groups(rows)
    primary_key = tuple(primary["group"][k] for k in GROUP_KEYS)
    entries = []
    for key in sorted(groups, key=lambda g: tuple("" if v is None else str(v) for v in g)):
        group = dict(zip(GROUP_KEYS, key))
        result = audit(groups[key], "football", "raw", market=group["market"])
        summary = summarize(result)
        primary_lines = summary["methods"].get(PRIMARY_DEVIG, {}).get("lines", {})
        entries.append(dict(id=group_id(group), group=group, primary=key == primary_key,
                            provenance=dict(provenance[key]), pValue=primary_lines.get("oneSidedPValue"), **summary))
    exploratory = holm_bonferroni([e for e in entries if not e["primary"]])
    primary_entry = next((e for e in entries if e["primary"]), None)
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
             f"Primary test (registered {reg['registeredAt']}): {group_id(reg['group'])}, "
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
