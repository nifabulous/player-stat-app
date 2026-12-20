"""Unit tests for the shadow-only NBA Over 3PM specialist model."""

from __future__ import annotations

import math
import unittest

from ml.three_pm_specialist import (
    evaluate_three_pm_models,
    line_to_over_threshold,
    negbin_prob_at_least,
    opponent_tpa_factor,
    poisson_prob_at_least,
    predict_three_pm,
    shrink_three_point_pct,
)


class ThreePmSpecialistTests(unittest.TestCase):
    def test_line_to_over_threshold(self) -> None:
        self.assertEqual(line_to_over_threshold(0.5), 1)
        self.assertEqual(line_to_over_threshold(1.5), 2)
        self.assertEqual(line_to_over_threshold(2.5), 3)
        self.assertEqual(line_to_over_threshold(2.0), 3)

    def test_negbin_converges_to_poisson_when_phi_zero(self) -> None:
        for mean in (0.5, 1.8, 3.4):
            for k in (1, 2, 3, 5):
                self.assertAlmostEqual(
                    negbin_prob_at_least(mean, k, phi=0.0),
                    poisson_prob_at_least(mean, k),
                    places=9,
                )

    def test_negbin_probabilities_are_valid_and_monotone(self) -> None:
        probs = [negbin_prob_at_least(2.2, k, phi=0.15) for k in range(0, 7)]
        self.assertEqual(probs[0], 1.0)
        for i in range(len(probs) - 1):
            self.assertGreaterEqual(probs[i], probs[i + 1])
            self.assertGreaterEqual(probs[i], 0.0)
            self.assertLessEqual(probs[i], 1.0)

    def test_beta_binomial_shrinkage_resists_small_sample_extremes(self) -> None:
        # 5/5 in one game should shrink heavily toward league average 0.355.
        shrunk_hot = shrink_three_point_pct(5.0, 5.0, 0.355, prior_attempts=250.0)
        self.assertLess(shrunk_hot, 0.38)
        self.assertGreater(shrunk_hot, 0.355)

        # 0/10 cold streak should also shrink heavily toward league average.
        shrunk_cold = shrink_three_point_pct(0.0, 10.0, 0.355, prior_attempts=250.0)
        self.assertGreater(shrunk_cold, 0.33)
        self.assertLess(shrunk_cold, 0.355)

        # High-volume elite shooter separates meaningfully from league mean.
        elite = shrink_three_point_pct(220.0, 500.0, 0.355, prior_attempts=250.0)
        self.assertGreater(elite, 0.40)

    def test_opponent_tpa_factor_is_bounded(self) -> None:
        self.assertEqual(opponent_tpa_factor(5000.0, 10, 35.0), 1.12)
        self.assertEqual(opponent_tpa_factor(10.0, 10, 35.0), 0.88)
        neutral = opponent_tpa_factor(350.0, 10, 35.0)
        self.assertAlmostEqual(neutral, 1.0, places=9)

    def test_predict_flags_buy_low_cold_streak_and_hot_regression(self) -> None:
        cold_history = [
            {"minutes": 32.0, "tpa": 8.0, "tpm": 4.0},
            {"minutes": 32.0, "tpa": 8.0, "tpm": 4.0},
            {"minutes": 32.0, "tpa": 8.0, "tpm": 4.0},
            {"minutes": 32.0, "tpa": 8.0, "tpm": 4.0},
            {"minutes": 32.0, "tpa": 8.0, "tpm": 4.0},
            # Recent L5 cold streak: 4/35 = 11.4%
            {"minutes": 32.0, "tpa": 7.0, "tpm": 1.0},
            {"minutes": 32.0, "tpa": 7.0, "tpm": 0.0},
            {"minutes": 32.0, "tpa": 7.0, "tpm": 1.0},
            {"minutes": 32.0, "tpa": 7.0, "tpm": 1.0},
            {"minutes": 32.0, "tpa": 7.0, "tpm": 1.0},
        ]
        cold_pred = predict_three_pm(
            cold_history,
            league_tpp=0.355,
            league_tpa_per_min=0.14,
            opp_factor=1.05,
            line=2.5,
        )
        self.assertIn("BUY_LOW_COLD_STREAK", cold_pred["reasonCodes"])
        self.assertIn("OPPONENT_3PA_ALLOWANCE", cold_pred["reasonCodes"])
        self.assertAlmostEqual(cold_pred["overProbability"] + cold_pred["underProbability"], 1.0, places=6)

        hot_history = [
            {"minutes": 28.0, "tpa": 6.0, "tpm": 2.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 2.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 2.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 2.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 2.0},
            # Recent L5 hot streak: 18/30 = 60.0%
            {"minutes": 28.0, "tpa": 6.0, "tpm": 4.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 3.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 4.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 3.0},
            {"minutes": 28.0, "tpa": 6.0, "tpm": 4.0},
        ]
        hot_pred = predict_three_pm(
            hot_history,
            league_tpp=0.355,
            league_tpa_per_min=0.14,
            line=2.5,
        )
        self.assertIn("HOT_STREAK_REGRESSION_RISK", hot_pred["reasonCodes"])

    def test_integer_line_separates_push_probability(self) -> None:
        hist = [{"minutes": 30.0, "tpa": 6.0, "tpm": 2.0}] * 10
        pred = predict_three_pm(
            hist,
            league_tpp=0.355,
            league_tpa_per_min=0.14,
            line=2.0,
        )
        self.assertGreater(pred["pushProbability"], 0.0)
        total = pred["overProbability"] + pred["underProbability"] + pred["pushProbability"]
        self.assertAlmostEqual(total, 1.0, places=5)

    def test_evaluate_excludes_rows_updated_after_day_cutoff(self) -> None:
        logs = [
            {
                "game_id": "g1", "game_day": "2026-11-01", "scheduled_at": "2026-11-01T00:00:00Z",
                "game_updated_at": "2026-11-01T03:00:00Z", "line_updated_at": "2026-11-01T03:00:00Z",
                "player_id": "p1", "team_id": "t1", "opp_team_id": "t2",
                "minutes": 30.0, "tpa": 6.0, "tpm": 2.0,
            },
            # Corrected after 2026-11-02 cutoff -> must NOT be available to score 2026-11-02
            {
                "game_id": "g2", "game_day": "2026-11-01", "scheduled_at": "2026-11-01T00:00:00Z",
                "game_updated_at": "2026-11-01T03:00:00Z", "line_updated_at": "2026-11-03T12:00:00Z",
                "player_id": "p2", "team_id": "t2", "opp_team_id": "t1",
                "minutes": 30.0, "tpa": 6.0, "tpm": 2.0,
            },
            {
                "game_id": "g3", "game_day": "2026-11-02", "scheduled_at": "2026-11-02T00:00:00Z",
                "game_updated_at": "2026-11-02T03:00:00Z", "line_updated_at": "2026-11-02T03:00:00Z",
                "player_id": "p2", "team_id": "t2", "opp_team_id": "t1",
                "minutes": 30.0, "tpa": 6.0, "tpm": 2.0,
            },
        ]
        report = evaluate_three_pm_models(logs, warmup_days=1)
        self.assertEqual(report["observationCutoffMode"], "utc-day-midnight")
        self.assertEqual(report["evaluatedPlayerGames"], 0)

    def test_tuned_defaults_match_js_specialist_parity(self) -> None:
        from ml.three_pm_specialist import (
            DEFAULT_MIN_HALF_LIFE_GAMES,
            DEFAULT_OPPONENT_PRIOR_GAMES,
            DEFAULT_PRIOR_ATTEMPTS,
            DEFAULT_PRIOR_MINUTES,
            DEFAULT_RATE_HALF_LIFE_GAMES,
        )
        self.assertEqual(DEFAULT_PRIOR_ATTEMPTS, 250.0)
        self.assertEqual(DEFAULT_PRIOR_MINUTES, 15.0)
        self.assertEqual(DEFAULT_RATE_HALF_LIFE_GAMES, 30.0)
        self.assertEqual(DEFAULT_MIN_HALF_LIFE_GAMES, 4.0)
        self.assertEqual(DEFAULT_OPPONENT_PRIOR_GAMES, 10.0)
        hist = [{"minutes": 20.0, "tpa": 5.0, "tpm": 2.0}] * 6 + [{"minutes": 34.0, "tpa": 8.5, "tpm": 3.0}] * 4
        pred = predict_three_pm(hist, league_tpp=0.355, league_tpa_per_min=0.14, opp_factor=1.04, line=2.5)
        self.assertGreater(pred["expectedMinutes"], 26.0)
        self.assertAlmostEqual(pred["projectedTpaPerMin"], 0.2434, places=4)

    def test_benchmark_product_classification_and_day_ci(self) -> None:
        from ml.three_pm_benchmark import _classify_product, _day_clustered_ci95
        self.assertEqual(_classify_product("sgm", None), "sgm")
        self.assertEqual(_classify_product("standalone", "https://example.com/sgm/1"), "standalone")
        self.assertEqual(_classify_product(None, "https://example.com/sgm/match"), "sgm")
        self.assertEqual(_classify_product(None, "https://example.com/match"), "unspecified")
        # Suppress CI below 5 day clusters
        self.assertEqual(_day_clustered_ci95({"2026-12-10": [0.01, 0.02], "2026-12-11": [-0.01, 0.0]}), (None, None))
        lo, hi = _day_clustered_ci95({f"2026-12-1{i}": [0.01 * (i - 2), 0.005] for i in range(5)})
        self.assertIsNotNone(lo)
        self.assertIsNotNone(hi)
        self.assertLess(lo, hi)

    def test_evaluate_three_pm_models_has_no_same_day_leakage(self) -> None:
        logs = []
        for day_i in range(1, 7):
            day = f"2026-11-0{day_i}"
            logs.append(
                {
                    "game_id": f"g{day_i}",
                    "game_day": day,
                    "scheduled_at": f"{day}T00:00:00Z",
                    "player_id": "p1",
                    "team_id": "t1",
                    "opp_team_id": "t2",
                    "minutes": 30.0,
                    "tpa": 7.0,
                    "tpm": 2.0 if day_i % 2 == 0 else 3.0,
                }
            )
            logs.append(
                {
                    "game_id": f"g{day_i}",
                    "game_day": day,
                    "scheduled_at": f"{day}T00:00:00Z",
                    "player_id": "p2",
                    "team_id": "t2",
                    "opp_team_id": "t1",
                    "minutes": 25.0,
                    "tpa": 4.0,
                    "tpm": 1.0,
                }
            )
        report = evaluate_three_pm_models(logs, warmup_days=2)
        self.assertEqual(report["evaluatedDays"], 4)
        self.assertEqual(report["evaluatedPlayerGames"], 8)
        for model_name in ("two_stage_negbin", "season_poisson", "rolling_10_poisson"):
            m = report["models"][model_name]
            self.assertEqual(m["count"], 32)  # 8 player-games * 4 lines
            self.assertTrue(math.isfinite(m["logLoss"]))
            self.assertTrue(math.isfinite(m["brier"]))
            self.assertGreaterEqual(m["ece"], 0.0)

    def test_p1_ablations_return_all_strategies_and_priors(self) -> None:
        from ml.three_pm_ablations import evaluate_prior_attempts_grid, evaluate_streak_strategies
        logs = []
        for day_i in range(1, 8):
            day = f"2026-11-0{day_i}"
            logs.append({
                "game_id": f"g{day_i}", "game_day": day, "scheduled_at": f"{day}T00:00:00Z",
                "player_id": "p1", "team_id": "t1", "opp_team_id": "t2",
                "minutes": 30.0, "tpa": 8.0, "tpm": 3.0 if day_i % 2 else 1.0,
            })
        strats = evaluate_streak_strategies(logs, warmup_days=2)
        self.assertEqual(set(strats.keys()), {"pure", "exclude_hot", "cold_only", "volume_surge"})
        self.assertGreater(strats["pure"]["playerGames"], 0)
        grid = evaluate_prior_attempts_grid(logs, warmup_days=2, priors=(100.0, 250.0))
        self.assertEqual([g["priorAttempts"] for g in grid], [100.0, 250.0])

    def test_python_matches_shared_parity_fixture(self) -> None:
        import json
        from pathlib import Path
        fixture = json.loads((Path(__file__).resolve().parent.parent / "test" / "fixtures" / "three-pm-parity.json").read_text())
        p = fixture["params"]
        pred = predict_three_pm(
            fixture["history"],
            league_tpp=p["leagueTpp"],
            league_tpa_per_min=p["leagueTpaPerMin"],
            league_minutes=p["leagueMinutes"],
            opp_factor=p["oppFactor"],
            line=p["line"],
        )
        for field in ("expectedMinutes", "projectedTpaPerMin", "opponentFactor", "expectedTpa", "expectedTpp", "expectedTpm", "overProbability", "underProbability", "pushProbability"):
            self.assertAlmostEqual(pred[field], fixture["expected"][field], places=6)
        self.assertEqual(pred["reasonCodes"], fixture["expected"]["reasonCodes"])

    def test_evaluate_frozen_three_pm_runs_enforces_pre_tipoff_and_dnp_exclusions(self) -> None:
        import json
        import sqlite3
        import tempfile
        from pathlib import Path
        from ml.three_pm_frozen_eval import evaluate_frozen_three_pm_runs

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "test.db"
            con = sqlite3.connect(db_path)
            con.executescript(
                """
                CREATE TABLE games (id TEXT PRIMARY KEY, sport TEXT, league TEXT, season TEXT, scheduled_at TEXT, status TEXT);
                CREATE TABLE player_game_lines (game_id TEXT, player_id TEXT, played INTEGER, minutes REAL, counts_json TEXT);
                CREATE TABLE agent_runs (id TEXT PRIMARY KEY, agent_name TEXT, agent_version TEXT, sport TEXT, season TEXT, status TEXT, completed_at TEXT, result_json TEXT);
                """
            )
            con.execute("INSERT INTO games VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-19T00:00:00Z', 'final')")
            con.execute("INSERT INTO games VALUES ('g2', 'basketball', 'NBA', '2026/27', '2026-12-21T00:00:00Z', 'scheduled')")
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p1', 1, 30.0, ?)", (json.dumps({"tpm": 3}),))
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p_dnp', 0, 0.0, ?)", (json.dumps({"tpm": 0}),))

            early_result = {"projections": [
                {"gameId": "g1", "playerId": "p1", "p1Plus": 0.8, "p2Plus": 0.5, "p3Plus": 0.2, "p4Plus": 0.1},
                {"gameId": "g1", "playerId": "p_dnp", "p1Plus": 0.6, "p2Plus": 0.3, "p3Plus": 0.1, "p4Plus": 0.05},
                {"gameId": "g2", "playerId": "p1", "p1Plus": 0.7, "p2Plus": 0.4, "p3Plus": 0.2, "p4Plus": 0.1},
            ]}
            late_result = {"projections": [
                {"gameId": "g1", "playerId": "p1", "p1Plus": 0.99, "p2Plus": 0.99, "p3Plus": 0.99, "p4Plus": 0.01},
            ]}
            con.execute("INSERT INTO agent_runs VALUES ('r1', 'three-pm-specialist', '5', 'basketball', '2026/27', 'completed', '2026-12-18T22:00:00Z', ?)", (json.dumps(early_result),))
            con.execute("INSERT INTO agent_runs VALUES ('r2', 'three-pm-specialist', '5', 'basketball', '2026/27', 'completed', '2026-12-19T01:00:00Z', ?)", (json.dumps(late_result),))
            con.commit()
            con.close()

            report = evaluate_frozen_three_pm_runs(db_path, season="2026/27")
            self.assertEqual(report["settledPlayerGames"], 1)
            self.assertEqual(report["pendingPlayerGames"], 1)
            self.assertEqual(report["uniqueSettledGames"], 1)
            self.assertEqual(report["uniqueSettledGameDays"], 1)
            self.assertEqual(report["exclusions"]["postTipoff"], 1)
            self.assertEqual(report["exclusions"]["confirmedDnp"], 1)
            self.assertEqual(report["exclusions"]["missingPlayerGameRecord"], 0)
            self.assertEqual(report["overall"]["count"], 4)
            self.assertEqual(report["byThreshold"]["3+"]["observedRate"], 1.0)
            self.assertEqual(report["byThreshold"]["3+"]["meanPredicted"], 0.2)
            self.assertEqual(report["byThreshold"]["4+"]["observedRate"], 0.0)
            self.assertIn("5", report["byVersion"])

            # Filtering to a non-existent version returns empty settled counts.
            v6_only = evaluate_frozen_three_pm_runs(db_path, season="2026/27", agent_version="6")
            self.assertEqual(v6_only["settledPlayerGames"], 0)
            self.assertEqual(v6_only["completedRuns"], 0)
            with self.assertRaises(ValueError):
                evaluate_frozen_three_pm_runs(db_path, season="2026/27", from_date="not-a-date")

    def test_evaluate_frozen_three_pm_runs_normalizes_timezone_offsets(self) -> None:
        import json
        import sqlite3
        import tempfile
        from pathlib import Path
        from ml.three_pm_frozen_eval import evaluate_frozen_three_pm_runs

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "tz.db"
            con = sqlite3.connect(db_path)
            con.executescript(
                """
                CREATE TABLE games (id TEXT PRIMARY KEY, sport TEXT, league TEXT, season TEXT, scheduled_at TEXT, status TEXT);
                CREATE TABLE player_game_lines (game_id TEXT, player_id TEXT, played INTEGER, minutes REAL, counts_json TEXT);
                CREATE TABLE agent_runs (id TEXT PRIMARY KEY, agent_name TEXT, agent_version TEXT, sport TEXT, season TEXT, status TEXT, completed_at TEXT, result_json TEXT);
                """
            )
            # 2026-12-20T00:00:00+02:00 is 2026-12-19T22:00:00Z
            con.execute("INSERT INTO games VALUES ('g_tz', 'basketball', 'NBA', '2026/27', '2026-12-20T00:00:00+02:00', 'final')")
            con.execute("INSERT INTO player_game_lines VALUES ('g_tz', 'p1', 1, 30.0, ?)", (json.dumps({"tpm": 2}),))
            # 23:00Z is AFTER 22:00Z even though '2026-12-19...' < '2026-12-20...' lexically!
            late_payload = json.dumps({"projections": [{"gameId": "g_tz", "playerId": "p1", "p1Plus": 0.9, "p2Plus": 0.8, "p3Plus": 0.5, "p4Plus": 0.2}]})
            con.execute("INSERT INTO agent_runs VALUES ('r_late', 'three-pm-specialist', '6', 'basketball', '2026/27', 'completed', '2026-12-19T23:00:00Z', ?)", (late_payload,))
            con.commit()
            con.close()

            report = evaluate_frozen_three_pm_runs(db_path, season="2026/27")
            self.assertEqual(report["settledPlayerGames"], 0)
            self.assertEqual(report["exclusions"]["postTipoff"], 1)

    def test_evaluate_frozen_three_pm_runs_rejects_malformed_tpm(self) -> None:
        import json
        import sqlite3
        import tempfile
        from pathlib import Path
        from ml.three_pm_frozen_eval import evaluate_frozen_three_pm_runs

        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "bad_tpm.db"
            con = sqlite3.connect(db_path)
            con.executescript(
                """
                CREATE TABLE games (id TEXT PRIMARY KEY, sport TEXT, league TEXT, season TEXT, scheduled_at TEXT, status TEXT);
                CREATE TABLE player_game_lines (game_id TEXT, player_id TEXT, played INTEGER, minutes REAL, counts_json TEXT);
                CREATE TABLE agent_runs (id TEXT PRIMARY KEY, agent_name TEXT, agent_version TEXT, sport TEXT, season TEXT, status TEXT, completed_at TEXT, result_json TEXT);
                """
            )
            con.execute("INSERT INTO games VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-20T00:00:00Z', 'final')")
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p_bad', 1, 25.0, ?)", (json.dumps({"tpm": "unknown"}),))
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p_neg', 1, 25.0, ?)", (json.dumps({"tpm": -1}),))
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p_bool', 1, 25.0, ?)", (json.dumps({"tpm": True}),))
            payload = json.dumps({"projections": [
                {"gameId": "g1", "playerId": "p_bad", "p1Plus": 0.5, "p2Plus": 0.3, "p3Plus": 0.1, "p4Plus": 0.05},
                {"gameId": "g1", "playerId": "p_neg", "p1Plus": 0.5, "p2Plus": 0.3, "p3Plus": 0.1, "p4Plus": 0.05},
                {"gameId": "g1", "playerId": "p_bool", "p1Plus": 0.5, "p2Plus": 0.3, "p3Plus": 0.1, "p4Plus": 0.05},
            ]})
            con.execute("INSERT INTO agent_runs VALUES ('r1', 'three-pm-specialist', '6', 'basketball', '2026/27', 'completed', '2026-12-19T22:00:00Z', ?)", (payload,))
            con.commit()
            con.close()

            report = evaluate_frozen_three_pm_runs(db_path, season="2026/27")
            self.assertEqual(report["settledPlayerGames"], 0)
            self.assertEqual(report["exclusions"]["malformedOrMissingTpm"], 3)
            self.assertEqual(report["exclusions"]["confirmedDnp"], 0)
            self.assertEqual(report["exclusions"]["missingPlayerGameRecord"], 0)


if __name__ == "__main__":
    unittest.main()
