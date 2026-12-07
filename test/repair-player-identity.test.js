'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {planIdentityRepair, applyIdentityRepair} = require('../server/repair-player-identity');

function fusedFixture() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('okc', 'basketball', 'NBA', 'Thunder', 1), ('opp', 'basketball', 'NBA', 'Opponent', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('keep', 'basketball', 'Jaylin Williams', NULL, '2026-11-24T00:00:00.000Z'),
      ('split', 'basketball', 'Jalen Williams', NULL, '2026-11-26T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('g-shared', 'basketball', 'NBA', '2026/27', '2026-10-21T00:00:00.000Z', 'final', 'okc', 'opp', 110, 100, 'flashscore-web', '2026-10-21T06:00:00.000Z'),
      ('g-next', 'basketball', 'NBA', '2026/27', '2026-11-28T00:00:00.000Z', 'scheduled', 'okc', 'opp', NULL, NULL, 'espn-schedule', '2026-11-26T06:00:00.000Z');
    INSERT INTO player_aliases VALUES
      ('espn-schedule', 'jaylin-espn', '2026/27', 'keep', 'Jaylin Williams', 'okc', 'name-team', 0.8, NULL),
      ('espn-schedule', 'jalen-espn', '2026/27', 'keep', 'Jalen Williams', 'okc', 'name-team', 0.8, NULL),
      ('flashscore-web', 'jalen-fs', '2026/27', 'keep', 'Jalen Williams', 'okc', 'name-team', 0.8, NULL);
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('g-shared', 'keep', 'okc', 'flashscore-web', 1, NULL, 30, 12, '{"gp":1,"min":30}', NULL, NULL, '2026-10-21T06:00:00.000Z');
    INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
      player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
      VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', 'inj-1', 'jalen-espn', 'okc', 'keep', 'okc', 'Jalen Williams', 'Thunder', 'out', 'out', NULL, NULL, NULL, 'Leg', NULL, NULL, '2026-11-26T07:00:00.000Z', '{}');
    INSERT INTO player_availability_evidence (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
      VALUES ('g-next', 'keep', 'out', NULL, 'unknown', 'espn-injuries', NULL, '2026-11-26T07:00:00.000Z', 0.9, '{"athlete":{"links":[{"href":"https://www.espn.com/nba/player/_/id/jalen-espn/jalen-williams"}]}}');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('run-before', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-24T22:00:00.000Z', '2026-11-24T22:00:00.000Z', 'succeeded', '{}'),
      ('run-after', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-26T08:00:00.000Z', '2026-11-26T08:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at) VALUES
      ('fc-jalen', 'run-before', 'g-next', 'keep', '2026-11-24T22:00:00.000Z', '2026-11-24T22:00:00.000Z', '{"playerId":"keep"}', '{}', '{}', '{}', NULL, NULL),
      ('fc-bad', 'run-after', 'g-next', 'keep', '2026-11-26T08:00:00.000Z', '2026-11-26T08:00:00.000Z', '{"playerId":"keep"}', '{}', '{}', '{}', NULL, NULL);
  `);
  return db;
}

function spec() {
  return {
    id: 'fixture-split', season: '2026/27', keepPlayerId: 'keep', splitPlayerId: 'split',
    aliases: [{provider: 'espn-schedule', providerPlayerId: 'jalen-espn'}, {provider: 'flashscore-web', providerPlayerId: 'jalen-fs'}],
    linesToSplit: [{gameId: 'g-shared', minutes: 30, points: 12}],
    linesToRestore: [{game_id: 'g-shared', team_id: 'okc', provider: 'flashscore-web', started: 0, position: null, minutes: 17, points: 5,
      counts_json: '{"gp":1,"min":17}', rating: null, source_url: null, played: 1, availability_status: 'played', not_played_reason: null}],
    injuryProviderPlayerId: 'jalen-espn',
    evidenceAthleteId: 'jalen-espn',
    forecastsToSplit: ['fc-jalen'],
    forecastsToRestore: [{id: 'fc-jaylin', run_id: 'run-before', game_id: 'g-next', generated_at: '2026-11-24T22:00:00.000Z', cutoff_at: '2026-11-24T22:00:00.000Z',
      feature_snapshot_json: '{"playerId":"deleted-jaylin-id"}', minutes_json: '{}', production_json: '{}', probabilities_json: '{}', actual_json: null, actual_recorded_at: null}],
    forecastsToExclude: {ids: ['fc-bad'], reason: 'identity fusion fixture'},
  };
}

test('a dry run plans the split without writing', () => {
  const db = fusedFixture();
  const plan = planIdentityRepair(db, spec());
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.changes, {aliases: 2, linesMoved: 1, linesRestored: 1, injuryRows: 1, evidenceRows: 1, forecastsMoved: 1, forecastsRestored: 1, forecastsExcluded: 1});
  assert.equal(db.prepare("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jalen-espn'").get().id, 'keep');
  db.close();
});

test('applying separates every row and loses nothing', () => {
  const db = fusedFixture();
  const result = applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'});
  assert.equal(result.status, 'applied');
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  assert.equal(one("SELECT canonical_player_id AS id, resolution FROM player_aliases WHERE provider_player_id = 'jalen-espn'").id, 'split');
  assert.equal(one("SELECT resolution FROM player_aliases WHERE provider_player_id = 'jalen-fs'").resolution, 'reviewed');
  assert.equal(one("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jaylin-espn'").id, 'keep');
  assert.equal(one("SELECT minutes FROM player_game_lines WHERE game_id = 'g-shared' AND player_id = 'split'").minutes, 30);
  assert.equal(one("SELECT minutes FROM player_game_lines WHERE game_id = 'g-shared' AND player_id = 'keep'").minutes, 17);
  assert.equal(one("SELECT canonical_player_id AS id FROM player_injury_reports WHERE provider_player_id = 'jalen-espn'").id, 'split');
  assert.equal(one("SELECT player_id AS id FROM player_availability_evidence WHERE game_id = 'g-next'").id, 'split');
  assert.equal(one("SELECT player_id AS id, json_extract(feature_snapshot_json, '$.playerId') AS snap FROM player_predictions WHERE id = 'fc-jalen'").snap, 'split');
  assert.equal(one("SELECT player_id AS id FROM player_predictions WHERE id = 'fc-jaylin'").id, 'keep');
  assert.equal(one("SELECT excluded_reason AS r FROM player_predictions WHERE id = 'fc-bad'").r, 'identity fusion fixture');
  assert.equal(one('SELECT COUNT(*) AS n FROM player_predictions').n, 3, 'two original rows plus one restored');
  assert.ok(Array.isArray(result.before.lines) && result.before.lines.length === 1, 'before-images are returned for the repair log');
  db.close();
});

test('a second apply is a no-op', () => {
  const db = fusedFixture();
  applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'});
  const again = applyIdentityRepair(db, spec(), {now: '2026-11-27T13:00:00.000Z'});
  assert.equal(again.status, 'already-applied');
  db.close();
});

test('an unexpected state aborts before any write', () => {
  const db = fusedFixture();
  db.prepare("UPDATE player_game_lines SET minutes = 29 WHERE game_id = 'g-shared'").run();
  assert.throws(() => applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'}), /repair precondition failed/);
  assert.equal(db.prepare("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jalen-espn'").get().id, 'keep');
  db.close();
});
