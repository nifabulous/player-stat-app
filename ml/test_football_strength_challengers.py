import unittest

from ml.football_strength_challengers import (
    elo_probabilities,
    evaluate_strength_challengers,
    poisson_1x2,
)


class FootballStrengthChallengersTest(unittest.TestCase):
    def test_probabilities_sum_to_one_and_respect_strength_order(self):
        ph, pd, pa = elo_probabilities(1650.0, 1450.0)
        self.assertAlmostEqual(ph + pd + pa, 1.0, places=6)
        self.assertGreater(ph, pa)

        qh, qd, qa = poisson_1x2(2.2, 0.9)
        self.assertAlmostEqual(qh + qd + qa, 1.0, places=6)
        self.assertGreater(qh, qa)
        # High-rate Poisson stays normalized without truncating at 10 goals
        hh, hd, ha = poisson_1x2(6.0, 5.5)
        self.assertAlmostEqual(hh + hd + ha, 1.0, places=6)
        self.assertGreater(hh, ha)

    def test_chronological_evaluation_is_shadow_only_and_penalizes_promoted_prior(self):
        matches = [
            dict(date="2026-12-01T20:00:00-05:00", homeTeam="City", awayTeam="Hull", homeGoals=3, awayGoals=0, homeXg=2.6, awayXg=0.4, awayPromoted=True, odds1x2=[1.23, 7.66, 13.47], oddsCapturedAt="2026-12-02T00:30:00Z"),
            dict(date="2026-12-02T15:00:00Z", homeTeam="Hull", awayTeam="City", homeGoals=0, awayGoals=2, homeXg=0.7, awayXg=2.1, homePromoted=True, odds1x2=[9.0, 5.5, 1.32], oddsCapturedAt="2026-12-02T14:30:00Z"),
            dict(date="2026-12-03", homeTeam="City", awayTeam="Arsenal", homeGoals=1, awayGoals=1, homeXg=1.4, awayXg=1.3, odds1x2=[2.1, 3.4, 3.5], oddsCapturedAt="2026-12-02T23:00:00Z"),
        ]
        res = evaluate_strength_challengers(matches)
        self.assertTrue(res["shadowOnly"])
        self.assertFalse(res["promotionAllowed"])
        # 2026-12-01T20:00-05:00 converts to UTC 2026-12-02 -> 2 UTC days total
        self.assertEqual(res["days"], 2)
        self.assertEqual(res["matches"], 3)
        self.assertIsNotNone(res["challengers"]["elo"]["logLoss"])
        self.assertIsNotNone(res["challengers"]["opponentAdjusted"]["logLoss"])
        self.assertEqual(res["marketBenchmark"]["count"], 3)
        # Reversing same-day matches must produce identical benchmark metrics.
        res_rev = evaluate_strength_challengers([matches[1], matches[0], matches[2]])
        self.assertEqual(res["challengers"], res_rev["challengers"])

    def test_late_night_match_does_not_leak_across_utc_midnight(self):
        # 23:30Z result observed at 02:00Z (after 00:30Z kickoff on Dec 2) must NOT leak into m2's prediction.
        m1_win = dict(date="2026-12-01T23:30:00Z", resultObservedAt="2026-12-02T02:00:00Z", homeTeam="City", awayTeam="Hull", homeGoals=5, awayGoals=0)
        m1_loss = dict(date="2026-12-01T23:30:00Z", resultObservedAt="2026-12-02T02:00:00Z", homeTeam="City", awayTeam="Hull", homeGoals=0, awayGoals=5)
        m2 = dict(date="2026-12-02T00:30:00Z", homeTeam="City", awayTeam="Arsenal", homeGoals=1, awayGoals=1)
        res_win = evaluate_strength_challengers([m1_win, m2])
        res_loss = evaluate_strength_challengers([m1_loss, m2])
        self.assertEqual(res_win["lastMatchPredictions"], res_loss["lastMatchPredictions"])

        # Missing resultObservedAt must not synthesize an update timestamp.
        m1_unobs = dict(date="2026-12-01T12:00:00Z", homeTeam="City", awayTeam="Hull", homeGoals=5, awayGoals=0)
        res_unobs = evaluate_strength_challengers([m1_unobs, m2])
        self.assertEqual(res_unobs["updatesSkippedNoObservedAt"], 2)
        self.assertEqual(res_unobs["lastMatchPredictions"], res_win["lastMatchPredictions"])
