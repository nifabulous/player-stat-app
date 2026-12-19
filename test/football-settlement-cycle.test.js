'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runFootballSettlementCycle} = require('../server/football-settlement-cycle');

function seedFootballFixture(db) {
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('h', 'Home'), ('a', 'Away')").run();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score) VALUES
    ('m1', 1000001, '2026-12-19', '2026-12-19T12:00:00.000Z', 'h', 'a', 'scheduled', NULL, NULL),
    ('m2', 1000001, '2026-12-19', '2026-12-19T11:00:00.000Z', 'h', 'a', 'finished', 2, 1),
    ('m3', 1000001, '2026-12-19', '2026-12-19T11:30:00.000Z', 'h', 'a', 'finished', NULL, NULL)`).run();
  db.prepare(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status, config_json)
    VALUES ('r1', 'premier-league', '2026/27', 'poisson', '1', '2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.000Z', 3, 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, market_json, actual_json, settled_at) VALUES
    ('p1', 'r1', 'm1', '2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.000Z', '{}', '{}', '{}', NULL, NULL),
    ('p2', 'r1', 'm2', '2026-12-19T10:00:00.000Z', '2026-12-19T10:00:00.000Z', '{}', '{}', '{}', '{"homeScore":1,"awayScore":1,"result":"draw","totalGoals":2,"over25":false,"bttsYes":true}', '2026-12-19T13:30:00.000Z')`).run();
}

test('runFootballSettlementCycle retries overdue results, settles finished matches, and reconciles score corrections', async () => {
  const db = openDb(':memory:');
  try {
    seedFootballFixture(db);
    let retriedIds = [];
    const res = await runFootballSettlementCycle({
      db,
      now: '2026-12-19T15:00:00.000Z',
      refreshResults: async ({matchIds}) => {
        retriedIds = matchIds;
        db.prepare("UPDATE football_matches SET status = 'finished', home_score = 3, away_score = 0 WHERE id = 'm1'").run();
        return {updated: 1};
      },
    });

    assert.deepEqual(retriedIds.sort(), ['m1', 'm3']);
    assert.equal(res.status, 'succeeded');
    assert.equal(res.settled, 1);
    assert.equal(res.corrected, 1);
    assert.equal(res.corrections[0].matchId, 'm2');
    assert.deepEqual(res.corrections[0].previous, {homeScore: 1, awayScore: 1});
    assert.deepEqual(res.corrections[0].updated, {homeScore: 2, awayScore: 1});
    assert.equal(res.overdueCount, 0);
    assert.equal(res.incompleteCount, 1);
    assert.equal(res.evaluationRefreshed, true);

    const p1 = JSON.parse(db.prepare("SELECT actual_json FROM football_predictions WHERE id = 'p1'").get().actual_json);
    assert.equal(p1.result, 'home');
    assert.equal(p1.over25, true);
    const p2 = JSON.parse(db.prepare("SELECT actual_json FROM football_predictions WHERE id = 'p2'").get().actual_json);
    assert.equal(p2.result, 'home');
    assert.equal(p2.over25, true);
  } finally {
    db.close();
  }
});

test('runFootballSettlementCycle reports warning status when refreshResults fails without blocking settlement', async () => {
  const db = openDb(':memory:');
  try {
    seedFootballFixture(db);
    const res = await runFootballSettlementCycle({
      db,
      now: '2026-12-19T15:00:00.000Z',
      refreshResults: async () => { throw new Error('provider timeout'); },
    });
    assert.equal(res.status, 'completed-with-warnings');
    assert.equal(res.refresh.status, 'failed');
    assert.match(res.refresh.error, /provider timeout/);
    assert.equal(res.corrected, 1);
    assert.equal(res.overdueCount, 1);
  } finally {
    db.close();
  }
});
