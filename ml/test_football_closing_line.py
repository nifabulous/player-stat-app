import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

from ml.football_closing_line import analyse, main, report, usable


def priced(p, margin=1.05):
    """Decimal odds for a fair over probability p with a proportional margin."""
    return 1 / (p * margin), 1 / ((1 - p) * margin)


def rows(follow, n=200, seed=1):
    """Lines whose closing price moves toward the model by `follow` of the logit gap, plus noise."""
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        p_open = rng.uniform(0.3, 0.7)
        gap = rng.normal(0, 0.4)
        p_model = 1 / (1 + math.exp(-(math.log(p_open / (1 - p_open)) + gap)))
        move = follow * gap + rng.normal(0, 0.05)
        p_close = 1 / (1 + math.exp(-(math.log(p_open / (1 - p_open)) + move)))
        over, under = priced(p_open)
        close_over, close_under = priced(p_close)
        out.append(dict(event=f"m{i // 4}", entity="match", market="total_goals", source="sportybet", product="standalone",
                        line=2.5 + i % 4, over=over, under=under, closeOver=close_over, closeUnder=close_under,
                        raw=p_model, generated=f"2026-12-01T10:00:{i % 60:02d}Z"))
    return out


class ClosingLineTest(unittest.TestCase):
    def test_market_following_the_model_gives_a_positive_slope(self):
        result = analyse(usable(rows(0.5))[0])
        self.assertEqual(result["status"], "ok")
        self.assertGreater(result["slope"], 0.3)
        self.assertGreater(result["slopeT"], 5)
        self.assertGreater(result["towardModelShare"], 0.7)
        self.assertGreater(result["favouredSideCLV"], 0)
        self.assertGreater(result["favouredSideProbabilityMove"], 0)

    def test_a_market_that_ignores_the_model_gives_no_slope(self):
        result = analyse(usable(rows(0.0))[0])
        self.assertLess(abs(result["slope"]), 0.05)

    def test_rows_without_a_closing_price_or_repeated_lines_are_left_out(self):
        base = rows(0.5, n=40)
        extra = [dict(base[0], generated="2026-12-02T00:00:00Z"), dict(base[1], closeOver=None), {"skip": "no-paired-quote"}]
        data, counts = usable(base[2:] + extra + base[:1])
        self.assertEqual(counts["skipped"], 1)
        self.assertEqual(counts["noClosingPrice"], 1)
        self.assertEqual(counts["repeated"], 1)
        self.assertEqual(len(data), 39)
        kept = next(r for r in data if r["line"] == base[0]["line"] and r["event"] == base[0]["event"])
        self.assertEqual(kept["generated"], base[0]["generated"])

    def test_small_groups_are_reported_without_a_slope(self):
        self.assertEqual(analyse(usable(rows(0.5, n=10))[0])["status"], "too-few-lines")
        # Many lines from only a few matches carry little independent evidence.
        few = [dict(r, event=f"m{i % 3}", line=0.5 + i) for i, r in enumerate(rows(0.5, n=60))]
        result = analyse(usable(few)[0])
        self.assertEqual((result["status"], result["matches"]), ("too-few-matches", 3))
        self.assertNotIn("slope", result)

    def test_report_breaks_down_by_market_and_writes_new_files_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "rows.jsonl"
            source.write_text("\n".join(json.dumps(r) for r in rows(0.5)) + "\n")
            out = Path(tmp) / "report.json"
            self.assertEqual(main(["--input", str(source), "--out", str(out)]), 0)
            result = json.loads(out.read_text())
            self.assertEqual(set(result["markets"]), {"total_goals"})
            self.assertEqual(result["evidence"], "exploratory")
            with self.assertRaises(FileExistsError):
                main(["--input", str(source), "--out", str(out)])

    def test_a_model_equal_to_the_market_has_no_slope_to_report(self):
        from ml.market_stacking import devig
        same = [dict(r, raw=float(devig(r["over"], r["under"], "power"))) for r in rows(0.5)]
        self.assertEqual(analyse(usable(same)[0])["status"], "no-disagreement")

    def test_equal_prices_open_and_close_mean_no_move(self):
        flat = [dict(r, closeOver=r["over"], closeUnder=r["under"]) for r in rows(0.5)]
        result = analyse(usable(flat)[0])
        self.assertEqual(result["movedShare"], 0.0)
        self.assertIsNone(result["towardModelShare"])


if __name__ == "__main__":
    unittest.main()
