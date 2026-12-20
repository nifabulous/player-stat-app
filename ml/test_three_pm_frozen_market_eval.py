"""Unit tests for frozen production 3PM forecast vs market evaluation."""

from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from ml.three_pm_frozen_market_eval import evaluate_frozen_against_market


class ThreePmFrozenMarketEvalTests(unittest.TestCase):
    def test_joins_frozen_forecasts_to_strict_pre_tipoff_quotes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "mkt.db"
            con = sqlite3.connect(db_path)
            con.executescript(
                """
                CREATE TABLE games (id TEXT PRIMARY KEY, sport TEXT, league TEXT, season TEXT, scheduled_at TEXT, status TEXT);
                CREATE TABLE player_game_lines (game_id TEXT, player_id TEXT, played INTEGER, minutes REAL, counts_json TEXT);
                CREATE TABLE agent_runs (id TEXT PRIMARY KEY, agent_name TEXT, agent_version TEXT, sport TEXT, season TEXT, status TEXT, completed_at TEXT, result_json TEXT);
                CREATE TABLE market_lines (id TEXT PRIMARY KEY, provider TEXT, game_id TEXT, player_id TEXT, market TEXT, scope TEXT, line REAL, over_odds REAL, under_odds REAL, captured_at TEXT, imported_at TEXT, source_url TEXT, payload_json TEXT);
                """
            )
            con.execute("INSERT INTO games VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-20T00:00:00Z', 'final')")
            con.execute("INSERT INTO games VALUES ('g2', 'basketball', 'NBA', '2026/27', '2026-12-21T00:00:00Z', 'scheduled')")
            con.execute("INSERT INTO player_game_lines VALUES ('g1', 'p1', 1, 30.0, ?)", (json.dumps({"tpm": 3}),))
            payload = json.dumps({"projections": [
                {"gameId": "g1", "playerId": "p1", "p1Plus": 0.9, "p2Plus": 0.7, "p3Plus": 0.4, "p4Plus": 0.15},
                {"gameId": "g2", "playerId": "p1", "p1Plus": 0.85, "p2Plus": 0.65, "p3Plus": 0.35, "p4Plus": 0.12},
            ]})
            con.execute("INSERT INTO agent_runs VALUES ('r1', 'three-pm-specialist', '6', 'basketball', '2026/27', 'completed', '2026-12-19T20:00:00Z', ?)", (payload,))
            # Valid pre-tipoff quote on 1.5 line
            con.execute("INSERT INTO market_lines VALUES ('q1', 'stake-sportsbook', 'g1', 'p1', 'threes', 'player', 1.5, 1.90, 1.90, '2026-12-19T22:00:00Z', '2026-12-19T22:01:00Z', 'https://stake.com/match', '{}')")
            # Late import -> must be excluded
            con.execute("INSERT INTO market_lines VALUES ('q2', 'stake-sportsbook', 'g1', 'p1', 'threes', 'player', 2.5, 2.20, 1.65, '2026-12-19T23:00:00Z', '2026-12-20T00:05:00Z', 'https://stake.com/sgm/x', '{\"product\":\"sgm\"}')")
            # Pending game valid quote
            con.execute("INSERT INTO market_lines VALUES ('q3', 'stake-sportsbook', 'g2', 'p1', 'threes', 'player', 1.5, 1.85, 1.95, '2026-12-20T10:00:00Z', '2026-12-20T10:01:00Z', 'https://stake.com/match', '{\"product\":\"standalone\"}')")
            # Unsupported integer line
            con.execute("INSERT INTO market_lines VALUES ('q4', 'stake-sportsbook', 'g1', 'p1', 'threes', 'player', 2.0, 2.00, 1.80, '2026-12-19T22:00:00Z', '2026-12-19T22:01:00Z', 'https://stake.com/match', '{}')")
            # Pre-tipoff SGM quote -> tracked separately in byProduct["sgm"], excluded from primary overall/ROI
            con.execute("INSERT INTO market_lines VALUES ('q5', 'stake-sportsbook', 'g1', 'p1', 'threes', 'player', 0.5, 1.50, 2.50, '2026-12-19T22:00:00Z', '2026-12-19T22:01:00Z', 'https://stake.com/sgm/y', '{\"product\":\"sgm\"}')")
            con.commit()
            con.close()

            report = evaluate_frozen_against_market(db_path, season="2026/27")
            self.assertEqual(report["settledQuotes"], 1)
            self.assertEqual(report["settledStandaloneQuotes"], 0)
            self.assertEqual(report["settledUnspecifiedQuotes"], 1)
            self.assertEqual(report["settledSgmQuotes"], 1)
            self.assertEqual(report["unspecified"]["overValueBets"], 0)
            self.assertEqual(report["byProduct"]["sgm"]["overValueBets"], 0)
            self.assertIsNone(report["byProduct"]["sgm"]["overSimulatedRoi"])
            self.assertEqual(report["pendingQuotes"], 1)
            self.assertEqual(report["exclusions"]["postTipoffImported"], 1)
            self.assertEqual(report["exclusions"]["unsupportedLine"], 1)
            self.assertEqual(report["overall"]["overValueBets"], 1)
            self.assertAlmostEqual(report["overall"]["overProfitUnits"], 0.9, places=4)
            self.assertIn("6", report["byVersion"])
            self.assertIn("stake-sportsbook", report["byProvider"])


if __name__ == "__main__":
    unittest.main()
