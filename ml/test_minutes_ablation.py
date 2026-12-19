import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
import numpy as np
from ml.minutes_ablation import (
    COMPONENTS,
    load_jsonl_records,
    load_nba_records,
    paired_day_clustered_gain,
    predict_minutes,
    run_ablation,
    t_crit_95,
)


def make_record(**kwargs):
    return dict({
        "day": "2026-12-01",
        "played": True,
        "actualMinutes": 32.0,
        "recentMinutes": [38.0, 36.0, 35.0, 34.0],
        "expectedStarter": True,
        "priorMinutes": 30.0,
        "priorWeight": 0.2,
        "teammateAbsenceFactor": 1.05,
        "absSpread": 10.0,
    }, **kwargs)


class MinutesAblationTest(unittest.TestCase):
    def test_role_aware_blowout_and_ot_cap(self):
        starter = make_record(recentMinutes=[52.0, 50.0], expectedStarter=True, absSpread=12.0)
        bench = make_record(recentMinutes=[18.0, 18.0], expectedStarter=False, absSpread=12.0)

        self.assertGreater(predict_minutes(starter, ()), 48.0)
        self.assertEqual(predict_minutes(starter, ("ot_cap",)), 48.0)
        self.assertLess(predict_minutes(starter, ("blowout",)), predict_minutes(starter, ()))
        self.assertGreater(predict_minutes(bench, ("blowout",)), predict_minutes(bench, ()))
        # Empty recent minutes must respect the prior ablation toggle
        no_recent = make_record(recentMinutes=[], priorMinutes=28.0)
        self.assertEqual(predict_minutes(no_recent, ()), 0.0)
        self.assertEqual(predict_minutes(no_recent, ("prior",)), 28.0)

    def test_sequential_and_leave_one_out_ablation(self):
        records = [
            make_record(day=f"2026-12-{(i % 5) + 1:02d}", actualMinutes=31.0, expectedStarter=(i % 2 == 0))
            for i in range(20)
        ]
        result = run_ablation(records, regulation_minutes=48.0, min_days=30)
        self.assertEqual(result["scoringScope"], "conditional_on_play")
        self.assertEqual(result["excludedDidNotPlay"], 0)
        self.assertEqual(result["count"], 20)
        self.assertEqual(len(result["sequential"]), len(COMPONENTS) + 1)
        self.assertEqual(len(result["leaveOneOut"]), len(COMPONENTS))
        self.assertEqual([x["dropped"] for x in result["leaveOneOut"]], list(COMPONENTS))
        # high35Plus cohort must remain fixed across every variant (anchored on raw_1k)
        baseline_tail_n = result["sequential"][0]["metrics"]["high35Plus"]["count"]
        self.assertGreater(baseline_tail_n, 0)
        for step in result["sequential"] + result["leaveOneOut"]:
            self.assertEqual(step["metrics"]["high35Plus"]["count"], baseline_tail_n)
        self.assertIsNone(result["sequential"][1]["vsRaw1k"]["lower95"])
        self.assertFalse(result["sequential"][1]["vsRaw1k"]["clearsGate"])

    def test_paired_day_clustered_gain_gate(self):
        days = [f"2026-12-{d:02d}" for d in range(1, 32)]
        base = np.full(31, 4.0)
        better = np.full(31, 3.0)
        noisy = np.array([3.0 if i % 2 == 0 else 5.0 for i in range(31)])
        pass_res = paired_day_clustered_gain(base, better, days, min_days=30)
        self.assertTrue(pass_res["clearsGate"])
        self.assertGreater(pass_res["lower95"], 0.0)
        fail_res = paired_day_clustered_gain(base, noisy, days, min_days=30)
        self.assertFalse(fail_res["clearsGate"])
        with self.assertRaises(ValueError):
            paired_day_clustered_gain(base[:1], better[:1], days[:1], min_days=1)
        # Small cluster count uses exact wider Student-t(2) critical value (~4.303)
        self.assertAlmostEqual(t_crit_95(2), 4.3027, places=3)
        small_days = ["2026-12-01", "2026-12-02", "2026-12-03"]
        # Diffs [1.0, 0.0, 2.0] => mean=1.0, se=sqrt(1/3)~0.5774 => t(2)*se~2.484 => lower95 < 0
        small_res = paired_day_clustered_gain(np.array([4.0, 4.0, 4.0]), np.array([3.0, 4.0, 2.0]), small_days, min_days=3)
        self.assertLess(small_res["lower95"], 0.0)
        self.assertFalse(small_res["clearsGate"])

    def test_load_nba_records_compares_offset_timestamps_as_utc_instants(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "test.db"
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE games (id TEXT, league TEXT, status TEXT, scheduled_at TEXT)"
            )
            conn.execute(
                "CREATE TABLE player_predictions ("
                "id INTEGER, game_id TEXT, player_id TEXT, generated_at TEXT, "
                "cutoff_at TEXT, feature_snapshot_json TEXT, actual_json TEXT)"
            )
            conn.execute(
                "CREATE TABLE player_game_lines (game_id TEXT, player_id TEXT, updated_at TEXT)"
            )
            conn.execute(
                "INSERT INTO games VALUES ('g1', 'NBA', 'final', '2026-12-01T20:00:00Z')"
            )
            conn.executemany(
                "INSERT INTO player_game_lines VALUES (?, ?, ?)",
                [
                    ("g0_ok", "p_valid_offset", "2026-12-01T14:40:00Z"),
                    ("g0_late", "p_late_obs", "2026-12-01T14:55:00Z"),
                    ("g0_ok", "p_spread_after_gen", "2026-12-01T14:40:00Z"),
                ],
            )
            actual = json.dumps({"played": True, "minutes": 30.0})
            # 10:30-05:00 == 15:30Z > 15:00Z cutoff (must reject)
            future_recent = json.dumps({
                "recent": [{"gameId": "g0_fut", "scheduledAt": "2026-12-01T10:30:00-05:00", "minutes": 35.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 4.0, "capturedAt": "2026-12-01T14:00:00Z"}},
            })
            future_spread = json.dumps({
                "recent": [{"gameId": "g0_ok", "scheduledAt": "2026-11-30T19:00:00Z", "minutes": 35.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 9.0, "capturedAt": "2026-12-01T10:30:00-05:00"}},
            })
            # Missing scheduledAt on a recent game entry must fail closed (reject)
            untimestamped_recent = json.dumps({
                "recent": [{"minutes": 35.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 4.0, "capturedAt": "2026-12-01T14:00:00Z"}},
            })
            # Observed after generatedAt (14:55Z > 14:50Z) must reject
            late_obs = json.dumps({
                "recent": [{"gameId": "g0_late", "scheduledAt": "2026-12-01T12:00:00Z", "minutes": 34.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 5.0, "capturedAt": "2026-12-01T14:30:00Z"}},
            })
            # Spread captured after generatedAt (14:55Z > 14:50Z) even though before cutoff (15:00Z) must reject
            spread_after_gen = json.dumps({
                "recent": [{"gameId": "g0_ok", "scheduledAt": "2026-12-01T09:30:00-05:00", "minutes": 34.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 5.0, "capturedAt": "2026-12-01T14:55:00Z"}},
            })
            # 09:30-05:00 == 14:30Z, line observed 14:40Z <= 14:50Z, spread 14:45Z <= 14:50Z (must accept)
            valid_offset = json.dumps({
                "recent": [{"gameId": "g0_ok", "scheduledAt": "2026-12-01T09:30:00-05:00", "minutes": 34.0, "started": True}],
                "gameMarkets": {"spread": {"absSpread": 5.0, "capturedAt": "2026-12-01T09:45:00-05:00"}},
            })
            conn.executemany(
                "INSERT INTO player_predictions VALUES (?, 'g1', ?, ?, ?, ?, ?)",
                [
                    (1, "p_future_recent", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", future_recent, actual),
                    (2, "p_future_spread", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", future_spread, actual),
                    (3, "p_untimestamped_recent", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", untimestamped_recent, actual),
                    (4, "p_late_obs", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", late_obs, actual),
                    (5, "p_spread_after_gen", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", spread_after_gen, actual),
                    (6, "p_valid_offset", "2026-12-01T14:50:00Z", "2026-12-01T15:00:00Z", valid_offset, actual),
                ],
            )
            conn.commit()
            conn.close()

            records = load_nba_records(db_path)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["recentMinutes"], [34.0])

    def test_load_jsonl_records_enforces_cutoff_and_reports_dnp_scope(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "frozen.jsonl"
            valid = {
                "day": "2026-12-01",
                "played": True,
                "actualMinutes": 31.0,
                "generatedAt": "2026-12-01T14:50:00Z",
                "cutoffAt": "2026-12-01T15:00:00Z",
                "scheduledAt": "2026-12-01T20:00:00Z",
                "recent": [{"scheduledAt": "2026-11-30T19:00:00Z", "observedAt": "2026-11-30T22:00:00Z", "minutes": 34.0}],
                "absSpread": 5.0,
                "spreadCapturedAt": "2026-12-01T14:30:00Z",
            }
            dnp = dict(valid, played=False, actualMinutes=0.0)
            missing_cutoff = dict(valid, cutoffAt=None)
            future_recent = dict(valid, recent=[{"scheduledAt": "2026-12-01T10:30:00-05:00", "observedAt": "2026-12-01T13:00:00-05:00", "minutes": 34.0}])
            missing_obs = dict(valid, recent=[{"scheduledAt": "2026-11-30T19:00:00Z", "minutes": 34.0}])
            unverified_spread = dict(valid, spreadCapturedAt=None)
            unverified_prior = dict(valid, priorMinutes=30.0, priorAsOf=None)
            late_absence = dict(valid, teammateAbsenceFactor=1.08, absenceAsOf="2026-12-01T14:55:00Z")
            path.write_text("\n".join(json.dumps(r) for r in [
                valid, dnp, missing_cutoff, future_recent, missing_obs, unverified_spread, unverified_prior, late_absence
            ]))

            recs = load_jsonl_records(path)
            self.assertEqual(len(recs), 2)
            out = run_ablation(recs, min_days=30)
            self.assertEqual(out["scoringScope"], "conditional_on_play")
            self.assertEqual(out["excludedDidNotPlay"], 1)
            self.assertEqual(out["count"], 1)
