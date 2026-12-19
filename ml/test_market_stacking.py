import unittest
import numpy as np
from ml.market_stacking import audit, audit_subgroups, devig, eligible, clustered_lower, holm_bonferroni, student_t_sf


def example(**kwargs):
    return dict({
        "sport":"football", "competition":"EPL", "modelVersion":"v1",
        "market":"goal_kicks_total", "source":"book", "product":"standalone",
        "entity":"match", "event":"f1", "captured":"2026-12-01T10:00:00Z",
        "imported":"2026-12-01T10:01:00Z", "cutoff":"2026-12-01T10:02:00Z",
        "generated":"2026-12-01T10:03:00Z", "start":"2026-12-01T11:00:00Z",
        "settled":"2026-12-01T14:00:00Z", "over":1.52, "under":2.48,
        "line":9.5, "actual":11, "raw":.6, "blended":.62,
    }, **kwargs)


class MarketTest(unittest.TestCase):
    def test_binary_margin(self):
        for method in ("proportional", "shin", "power"):
            self.assertAlmostEqual(devig(1.4, 3, method) + devig(3, 1.4, method), 1)
            self.assertAlmostEqual(devig(1.85, 1.85, method), .5)
        self.assertGreater(devig(1.4, 3, "power"), devig(1.4, 3, "proportional"))

    def test_frozen_rows(self):
        rows, counts = eligible([example(), example(raw=.1, generated="2026-12-01T10:04:00Z"),
            example(product="sgm"), example(imported="2026-12-01T11:00:00Z"),
            example(sport="basketball"), example(raw=None), example(line=10), example(over=1)],
            "football", "raw", "goal_kicks_total")
        self.assertEqual([r["p"] for r in rows], [.6, .6])
        self.assertEqual(counts["timing"], 1)
        self.assertEqual(counts["outsideScope"], 1)
        self.assertEqual(counts["repeated"], 1)
        self.assertEqual(counts["missingOrInvalidPriceOrProbability"], 2)
        self.assertEqual(counts["invalidIdentityOrLine"], 1)

    def test_cutoff_aware_folds(self):
        rows = []
        for day in range(1, 4):
            for i in range(8):
                r = example(event=f"{day}-{i}", raw=.35 if i%2 else .64, actual=8 if i%4<2 else 11)
                for k in ("captured","cutoff","generated","imported","start","settled"):
                    r[k] = r[k].replace("12-01", f"12-0{day}")
                if day == 1:
                    r["settled"] = "2026-12-02T14:00:00Z"
                rows.append(r)
        result = audit(rows, "football", "raw")
        self.assertEqual(result["evidence"], "insufficient")
        self.assertEqual(result["power"]["equalMarkets"]["skippedDays"], ["2026-12-02"])
        self.assertEqual(result["power"]["lines"]["forwardDays"], 1)
        self.assertIsNone(result["power"]["lines"]["dayLower95"])
        self.assertIsNone(audit([example()], "football", "raw")["shin"]["lines"]["jointAB"])

    def test_one_cluster_per_day(self):
        s = np.tile([[.1, .2], [-.1, -.2]], (15, 1))
        model = (np.array([1., .5]), np.eye(2)/30, s)
        self.assertIsNone(clustered_lower(model, np.arange(30)//2))
        self.assertLess(clustered_lower(model, np.arange(30)), .5)

    def test_mixed_groups_never_promote_review(self):
        mixed = [
            example(event="f1", market="goal_kicks_total", product="standalone"),
            example(event="f2", market="corners_total", product="sgm"),
        ]
        result = audit(mixed, "football", "raw")
        self.assertTrue(result["mixedGroups"])
        self.assertEqual(result["evidence"], "pooled_diagnostic_only")
        self.assertEqual(len(result["groups"]), 2)

        missing_id = audit([example(competition=None, modelVersion=None)], "football", "raw")
        self.assertTrue(missing_id["missingGroupIdentity"])
        self.assertEqual(missing_id["evidence"], "missing_group_identity")

        mixed_comp = audit([
            example(event="f1", competition="EPL", modelVersion="v1"),
            example(event="f2", competition="La Liga", modelVersion="v2"),
        ], "football", "raw")
        self.assertTrue(mixed_comp["mixedGroups"])
        self.assertEqual(mixed_comp["evidence"], "pooled_diagnostic_only")

        standalone_nba = audit([
            example(sport="basketball", competition="NBA", modelVersion="v7",
                    market="points", product="standalone"),
        ], "basketball", "raw", "points")
        self.assertFalse(standalone_nba["missingGroupIdentity"])
        self.assertFalse(standalone_nba["mixedGroups"])
        self.assertEqual(standalone_nba["primaryMethod"], "power")
        self.assertEqual(standalone_nba["evidence"], "insufficient")

    def test_holm_bonferroni_and_exploratory_subgroups(self):
        self.assertEqual(holm_bonferroni([]), [])
        adjusted = holm_bonferroni([
            {"id": "a", "pValue": 0.01},
            {"id": "b", "pValue": 0.04},
            {"id": "c", "pValue": 0.03},
            {"id": "missing", "pValue": None},
        ], alpha=0.05)
        by_id = {x["id"]: x for x in adjusted}
        self.assertAlmostEqual(by_id["a"]["holmAdjustedP"], 0.03)
        self.assertTrue(by_id["a"]["holmSignificant"])
        self.assertAlmostEqual(by_id["c"]["holmAdjustedP"], 0.06)
        self.assertFalse(by_id["c"]["holmSignificant"])
        self.assertAlmostEqual(by_id["b"]["holmAdjustedP"], 0.06)
        self.assertFalse(by_id["b"]["holmSignificant"])
        self.assertIsNone(by_id["missing"]["holmAdjustedP"])

        sub = audit_subgroups([
            example(event="f1", market="goal_kicks_total"),
            example(event="f2", market="corners_total"),
        ], "football", "raw")
        self.assertEqual(sub["primaryMethod"], "power")
        self.assertEqual(len(sub["exploratorySubgroups"]), 2)
        self.assertTrue(all(item["exploratory"] for item in sub["exploratorySubgroups"]))

        # Boundary test: at 30 days (df=29), t=1.67 has normal tail < 0.05 but exact t(29) tail > 0.05
        self.assertGreater(student_t_sf(1.67, 29), 0.05)
        self.assertAlmostEqual(student_t_sf(2.04523, 29), 0.025, places=4)
        self.assertAlmostEqual(student_t_sf(0.0, 29), 0.5, places=6)


class PooledAuditTest(unittest.TestCase):
    def test_a_registered_pool_spans_competitions_but_nothing_else(self):
        rows = [example(), example(event="f2", competition="La Liga")]
        self.assertEqual(audit(rows, "football", "raw")["evidence"], "pooled_diagnostic_only")
        pooled = audit(rows, "football", "raw", pooled=("competition",))
        self.assertFalse(pooled["mixedGroups"])
        self.assertEqual(pooled["pooled"], ["competition"])
        mixed_model = rows + [example(event="f3", modelVersion="v2")]
        self.assertTrue(audit(mixed_model, "football", "raw", pooled=("competition",))["mixedGroups"])

    def test_pooled_rows_must_still_name_their_competition(self):
        rows = [example(), example(event="f2", competition=None)]
        self.assertTrue(audit(rows, "football", "raw", pooled=("competition",))["missingGroupIdentity"])

    def test_only_competition_can_be_pooled(self):
        with self.assertRaises(ValueError):
            audit([example()], "football", "raw", pooled=("market",))
