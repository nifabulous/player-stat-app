"""Parity and safety tests for the shadow PF specialist."""

from __future__ import annotations

import unittest
import json
import subprocess
from pathlib import Path

from ml.pf_specialist import bounded_mean, negbin_prob_at_least, poisson_prob_at_least, score_pf_player


class PfSpecialistTests(unittest.TestCase):
    def test_negbin_converges_to_poisson(self) -> None:
        for mean in (0.5, 1.8, 3.4):
            for threshold in (1, 2, 3, 6):
                self.assertAlmostEqual(negbin_prob_at_least(mean, threshold, 0.0), poisson_prob_at_least(mean, threshold), places=9)

    def test_bounded_tail_is_monotone_and_six_plus_is_defined(self) -> None:
        result = score_pf_player([{"minutes": 30.0, "pf": 3.0}] * 10)
        probabilities = [result["probabilities"][f"p{i}Plus"] for i in range(1, 7)]
        self.assertTrue(all(left >= right for left, right in zip(probabilities, probabilities[1:])))
        self.assertGreaterEqual(probabilities[-1], 0.0)
        self.assertLessEqual(probabilities[-1], 1.0)
        self.assertLessEqual(bounded_mean(8.0), 6.0)

    def test_poisson_ablation_uses_poisson_tails(self) -> None:
        result = score_pf_player([{"minutes": 30.0, "pf": 3.0}] * 10, model="poisson", overdispersion_phi=0.8)
        raw_mean = result["rawExpectedPersonalFouls"]
        self.assertAlmostEqual(result["p2Plus"], poisson_prob_at_least(raw_mean, 2), places=6)

    def test_poisson_matches_shared_cross_language_parity_vector(self) -> None:
        fixture = json.loads(Path(__file__).resolve().parents[1].joinpath("test/fixtures/pf-poisson-parity.json").read_text())
        for row in fixture:
            self.assertAlmostEqual(poisson_prob_at_least(row["mean"], row["threshold"]), row["probability"], places=15)

    def test_poisson_parity_executes_the_javascript_reference(self) -> None:
        fixture = Path(__file__).resolve().parents[1].joinpath("test/fixtures/pf-poisson-parity.json")
        script = "const f=require('./test/fixtures/pf-poisson-parity.json'); const d=require('./server/specialist-distributions'); process.stdout.write(JSON.stringify(f.map(x=>d.poissonProbabilityAtLeast(x.mean,x.threshold))));"
        completed = subprocess.run(["node", "-e", script], cwd=fixture.parents[2], check=True, capture_output=True, text=True)
        javascript = json.loads(completed.stdout)
        expected = json.loads(fixture.read_text())
        for actual, row in zip(javascript, expected): self.assertAlmostEqual(actual, row["probability"], places=15)

    def test_missing_fouls_are_not_zero(self) -> None:
        result = score_pf_player([{"minutes": 30.0, "pf": 0.0}, {"minutes": 30.0}], missing_games=1)
        self.assertEqual(result["lastFiveFouls"], [0.0])
        self.assertIn("MISSING_PF_HISTORY", result["reasonCodes"])

    def test_python_matches_shared_parity_fixture(self) -> None:
        fixture = json.loads(Path(__file__).resolve().parents[1].joinpath("test/fixtures/pf-parity.json").read_text())
        result = score_pf_player(fixture["history"], **{key.replace("leagueFoulRate", "league_foul_rate").replace("leagueMinutes", "league_minutes").replace("expectedMinutes", "expected_minutes").replace("opponentFactor", "opponent_factor"): value for key, value in fixture["options"].items()})
        for key, expected in fixture["expected"].items():
            actual = result["probabilities"][key] if key.startswith("p") else result[key]
            self.assertAlmostEqual(actual, expected, places=5)


if __name__ == "__main__":
    unittest.main()
