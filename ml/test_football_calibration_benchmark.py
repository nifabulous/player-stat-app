import json
import tempfile
import unittest
from pathlib import Path

from ml.football_calibration_benchmark import (
    DEFAULT_PRIMARY, benchmark, group_id, load_primary, main, markdown, split_groups, write_new,
)

PRIMARY = {
    "registeredAt": "2026-12-19",
    "group": {"market": "total_goals", "source": "sportybet", "product": "standalone",
              "competition": "Premier League", "modelVersion": "2.0"},
    "devig": "power", "probability": "raw",
}


def row(day, event, competition="Premier League", actual=3, raw=0.55, **kwargs):
    stamp = f"2026-12-{day:02d}T"
    return dict({
        "sport": "football", "event": event, "entity": "match", "market": "total_goals",
        "source": "sportybet", "product": "standalone", "competition": competition, "modelVersion": "2.0",
        "line": 2.5, "over": 1.9, "under": 1.9, "raw": raw, "actual": actual,
        "captured": stamp + "10:00:00Z", "imported": stamp + "10:00:01Z", "cutoff": stamp + "10:00:02Z",
        "generated": stamp + "10:00:03Z", "start": stamp + "15:00:00Z", "settled": stamp + "18:00:00Z",
        "probabilitySource": "frozen", "importedAtSource": "imported_at", "settledAtSource": "result-observed",
    }, **kwargs)


def sample():
    rows = []
    for day in range(1, 7):
        for n in range(6):
            hit = (day + n) % 3 != 0
            rows.append(row(day, f"pl-{day}-{n}", actual=3 if hit else 1, raw=0.6 if hit else 0.45))
            rows.append(row(day, f"ll-{day}-{n}", competition="La Liga", actual=1 if hit else 3))
    rows.append({"skip": "no-paired-quote", "event": "x"})
    return rows


class BenchmarkTest(unittest.TestCase):
    def test_groups_are_never_pooled(self):
        groups, skips, provenance = split_groups(sample())
        self.assertEqual(sorted(k[3] for k in groups), ["La Liga", "Premier League"])
        self.assertEqual(skips, {"no-paired-quote": 1})
        self.assertEqual(provenance[tuple(PRIMARY["group"].values())]["probability:frozen"], 36)

    def test_primary_is_separate_from_the_holm_family(self):
        report = benchmark(sample(), PRIMARY)
        self.assertEqual(report["groups"], 2)
        primary = report["primary"]["result"]
        self.assertTrue(primary["primary"])
        self.assertEqual(primary["id"], group_id(PRIMARY["group"]))
        self.assertEqual(primary["evidence"], "insufficient")
        self.assertEqual(report["primary"]["status"], "insufficient")
        self.assertEqual([e["group"]["competition"] for e in report["exploratory"]], ["La Liga"])
        self.assertIn("holmAdjustedP", report["exploratory"][0])
        self.assertNotIn("holmAdjustedP", primary)
        self.assertEqual(set(primary["methods"]), {"proportional", "power", "shin"})
        self.assertEqual(report["skipped"], {"no-paired-quote": 1})

    def test_missing_primary_group_is_reported(self):
        report = benchmark([r for r in sample() if r.get("competition") != "Premier League"], PRIMARY)
        self.assertEqual(report["primary"]["status"], "no-rows")
        self.assertIsNone(report["primary"]["result"])
        self.assertIn("Status: no-rows", markdown(report))

    def test_markdown_lists_primary_first_and_notes_omitted_groups(self):
        text = markdown(benchmark(sample(), PRIMARY), limit=0)
        table = [line for line in text.splitlines() if line.startswith("| primary")]
        self.assertEqual(len(table), 1)
        self.assertIn("1 smaller exploratory groups are in the JSON report only.", text)

    def test_a_pooled_primary_spans_competitions_and_leaves_every_competition_exploratory(self):
        pooled = dict(PRIMARY, group={k: v for k, v in PRIMARY["group"].items() if k != "competition"}, pool=["competition"])
        report = benchmark(sample(), pooled)
        primary = report["primary"]["result"]
        self.assertEqual((primary["id"], primary["members"], primary["eligible"]),
                         ("total_goals|sportybet|standalone|*|2.0", 2, 72))
        self.assertEqual(primary["group"]["competition"], "*")
        self.assertEqual(primary["evidence"], "insufficient")
        self.assertEqual(sorted(e["group"]["competition"] for e in report["exploratory"]), ["La Liga", "Premier League"])
        self.assertIn("|*|", markdown(report))

    def test_a_forward_only_primary_ignores_matches_before_its_cutoff(self):
        forward = dict(PRIMARY, group={k: v for k, v in PRIMARY["group"].items() if k != "competition"}, pool=["competition"],
                       evaluateFrom="2026-12-04T00:00:00Z")
        primary = benchmark(sample(), forward)["primary"]["result"]
        # Days 4 to 6 count; days 1 to 3 (36 of 72 lines) are before the cutoff.
        self.assertEqual((primary["eligible"], primary["beforeEvaluateFrom"], primary["days"]), (36, 36, 3))
        self.assertEqual(primary["provenance"]["probability:frozen"], 36)
        # Rows with an assumed import time or pinned probabilities never count toward the forward-only primary.
        mixed = [dict(r, importedAtSource="captured_at") if r.get("event", "").endswith("-0") else r for r in sample()]
        mixed = [dict(r, probabilitySource="pinned") if r.get("event", "").endswith("-1") else r for r in mixed]
        primary = benchmark(mixed, forward)["primary"]["result"]
        self.assertEqual((primary["eligible"], primary["notConfirmatory"]), (24, 12))
        # A later match whose forecast was made before the cutoff does not count either.
        early_forecast = [dict(r, generated="2026-12-03T23:00:00Z") if r.get("event", "").startswith("pl-5") else r for r in sample()]
        primary = benchmark(early_forecast, forward)["primary"]["result"]
        self.assertEqual((primary["eligible"], primary["beforeEvaluateFrom"]), (30, 42))
        # Nor does a row that does not name its competition.
        unnamed = [dict(r, competition="unknown") if r.get("event", "").startswith("ll-6") else r for r in sample()]
        primary = benchmark(unnamed, forward)["primary"]["result"]
        self.assertEqual((primary["eligible"], primary["notConfirmatory"]), (30, 6))
        later = dict(forward, evaluateFrom="2027-01-01T00:00:00Z")
        report = benchmark(sample(), later)
        self.assertEqual(report["primary"]["status"], "no-rows")
        self.assertEqual(len(report["exploratory"]), 2)

    def test_registration_is_validated(self):
        registered = load_primary(DEFAULT_PRIMARY)
        self.assertEqual(registered["pool"], ["competition"])
        self.assertEqual(registered["group"], {k: v for k, v in PRIMARY["group"].items() if k != "competition"})
        self.assertIn("reason", registered["supersedes"])
        self.assertEqual(registered["evaluateFrom"], "2026-12-20T00:00:00Z")
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text(json.dumps(dict(PRIMARY, devig="shin")))
            with self.assertRaises(ValueError):
                load_primary(bad)
            bad.write_text(json.dumps(dict(PRIMARY, group={"market": "total_goals"})))
            with self.assertRaises(ValueError):
                load_primary(bad)
            bad.write_text(json.dumps(dict(PRIMARY, pool=["market"])))
            with self.assertRaises(ValueError):
                load_primary(bad)
            no_cutoff = dict(PRIMARY, group={k: v for k, v in PRIMARY["group"].items() if k != "competition"}, pool=["competition"])
            bad.write_text(json.dumps(no_cutoff))
            with self.assertRaises(ValueError):
                load_primary(bad)
            bad.write_text(json.dumps(dict(no_cutoff, evaluateFrom="soon")))
            with self.assertRaises(ValueError):
                load_primary(bad)
            for early in ("2026-12-19T23:59:59Z", "2026-12-01T00:00:00Z", "2026-12-21T00:00:00"):
                bad.write_text(json.dumps(dict(no_cutoff, evaluateFrom=early)))
                with self.assertRaises(ValueError, msg=early):
                    load_primary(bad)
            bad.write_text(json.dumps(dict(no_cutoff, evaluateFrom="2026-12-20T00:00:00Z")))
            self.assertEqual(load_primary(bad)["evaluateFrom"], "2026-12-20T00:00:00Z")

    def test_command_line_writes_new_files_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "rows.jsonl"
            source.write_text("\n".join(json.dumps(r) for r in sample()) + "\n")
            out, md = Path(tmp) / "report.json", Path(tmp) / "report.md"
            self.assertEqual(main(["--input", str(source), "--out", str(out), "--markdown", str(md)]), 0)
            self.assertEqual(json.loads(out.read_text())["groups"], 2)
            self.assertTrue(md.read_text().startswith("# Football calibration benchmark"))
            with self.assertRaises(FileExistsError):
                write_new(out, "again")


if __name__ == "__main__":
    unittest.main()
