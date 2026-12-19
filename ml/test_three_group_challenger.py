import unittest
import numpy as np

from ml.three_group_challenger import (
    MARKET_GROUPS,
    _evaluate_group,
    evaluate_three_groups,
    fit_regularized_market_only,
    fit_regularized_two_param,
)


def make_row(day_idx, market, over=1.91, under=1.91, raw=0.55, actual=10.0, line=9.5, idx=0):
    day = f"2026-11-{day_idx:02d}"
    return dict(
        sport="basketball",
        event=f"g-{day_idx}-{idx}",
        entity=f"p-{idx}",
        market=market,
        source="stake",
        product="standalone",
        line=line,
        over=over,
        under=under,
        raw=raw,
        blended=0.50,
        actual=actual,
        captured=f"{day}T10:00:00Z",
        imported=f"{day}T10:01:00Z",
        cutoff=f"{day}T10:02:00Z",
        generated=f"{day}T10:03:00Z",
        start=f"{day}T11:00:00Z",
        settled=f"{day}T14:00:00Z",
    )


class ThreeGroupChallengerTest(unittest.TestCase):
    def test_shrinkage_pulls_coefficients_toward_prior(self):
        rng = np.random.default_rng(7)
        xm = rng.normal(0.0, 0.8, 40)
        xr = rng.normal(0.0, 0.8, 40)
        y = rng.integers(0, 2, 40)
        a_weak, b_weak = fit_regularized_two_param(xm, xr, y, lam=0.5)
        a_strong, b_strong = fit_regularized_two_param(xm, xr, y, lam=1000.0)
        self.assertLess(abs(a_strong - 1.0), abs(a_weak - 1.0))
        self.assertLess(abs(b_strong), abs(b_weak))
        a_only = fit_regularized_market_only(xm, y, lam=1000.0)
        self.assertAlmostEqual(a_only, 1.0, places=1)

    def test_evaluate_three_groups_is_shadow_only_and_chronological(self):
        rows = []
        for d in range(1, 7):
            rows.append(make_row(d, "points", raw=0.60, actual=12.0 if d % 2 else 8.0, idx=1))
            rows.append(make_row(d, "pra", raw=0.58, actual=25.0 if d % 2 else 18.0, line=20.5, idx=2))
            rows.append(make_row(d, "threes", raw=0.52, actual=3.0 if d % 2 else 1.0, line=1.5, idx=3))
            # Unmapped market must be tracked separately
            rows.append(make_row(d, "customProp", raw=0.50, actual=2.0, line=1.5, idx=4))
            # Missing raw probability must never fall back to blended
            bad = make_row(d, "rebounds", raw=None, actual=10.0, idx=5)
            rows.append(bad)

        out = evaluate_three_groups(rows, lam=10.0, min_days=30)
        self.assertTrue(out["shadowOnly"])
        self.assertFalse(out["promotionAllowed"])
        self.assertEqual(set(out["groups"].keys()), set(MARKET_GROUPS.keys()))
        self.assertEqual(out["unmappedMarkets"], {"customProp": 6})
        for group_name, res in out["groups"].items():
            self.assertEqual(res["count"], 6, msg=group_name)
            self.assertEqual(res["days"], 6, msg=group_name)
            self.assertEqual(res["forwardDays"], 5, msg=group_name)
            self.assertIsNotNone(res["logLossChallenger"], msg=group_name)
            self.assertTrue(res["shadowOnly"], msg=group_name)
            self.assertFalse(res["promotionAllowed"], msg=group_name)
            self.assertFalse(res["meetsMinDays"], msg=group_name)

        # Direct call to _evaluate_group must also exclude integer-line pushes
        push_rec = dict(make_row(1, "points", line=10.0, actual=10.0), p=0.5, day="2026-11-01", time=1.0, known=2.0)
        self.assertEqual(_evaluate_group([push_rec])["count"], 0)
