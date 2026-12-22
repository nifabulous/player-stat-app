'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  AVAILABILITY_STATES,
  classifyAvailabilityState,
  findZeroMinutePlayedMisses,
} = require('../server/availability-states');

test('classifies all seven availability states and never treats ESPN omission as out', () => {
  const active = classifyAvailabilityState({status: 'available', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(active.state, AVAILABILITY_STATES.CONFIRMED_ACTIVE);
  assert.equal(active.eligibleForRecommendation, true);

  const probable = classifyAvailabilityState({status: 'probable', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(probable.state, AVAILABILITY_STATES.PROBABLE);
  assert.equal(probable.uncertaintyFlag, true);

  const quest = classifyAvailabilityState({status: 'questionable', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(quest.state, AVAILABILITY_STATES.QUESTIONABLE);
  assert.equal(quest.multiScenario, true);
  assert.equal(quest.eligibleForRecommendation, false);

  const doubtful = classifyAvailabilityState({status: 'doubtful', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(doubtful.state, AVAILABILITY_STATES.DOUBTFUL);
  assert.equal(doubtful.eligibleForRecommendation, false);

  const out = classifyAvailabilityState({status: 'out', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(out.state, AVAILABILITY_STATES.CONFIRMED_OUT);
  assert.equal(out.eligibleForProjection, false);

  const unlisted = classifyAvailabilityState({status: 'unknown', assessment: 'not_listed', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(unlisted.state, AVAILABILITY_STATES.UNKNOWN);
  assert.equal(unlisted.eligibleForProjection, true, 'absence from ESPN must not exclude a player');

  const stale = classifyAvailabilityState({status: 'out', observedAt: '2026-12-19T00:00:00.000Z', isFresh: false});
  assert.equal(stale.state, AVAILABILITY_STATES.STALE_EVIDENCE);
  assert.equal(stale.requireRefresh, true);

  const conflict = classifyAvailabilityState({status: 'out', assessment: 'needs_review', observedAt: '2026-12-22T00:00:00.000Z', isFresh: true});
  assert.equal(conflict.state, AVAILABILITY_STATES.UNKNOWN);
  assert.equal(conflict.reason, 'conflicting-evidence');

  const future = classifyAvailabilityState(
    {status: 'out', observedAt: '2026-12-22T01:00:00.000Z', isFresh: true},
    {asOf: '2026-12-22T00:00:00.000Z'},
  );
  assert.equal(future.state, AVAILABILITY_STATES.UNKNOWN);
  assert.equal(future.reason, 'observation-after-cutoff');

  const agedOut = classifyAvailabilityState(
    {status: 'out', observedAt: '2026-12-19T00:00:00.000Z'},
    {asOf: '2026-12-22T00:00:00.000Z', maxAgeHours: 36},
  );
  assert.equal(agedOut.state, AVAILABILITY_STATES.STALE_EVIDENCE);
});

test('tracks players projected for zero minutes who subsequently play in a final game', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t1', 'basketball', 'NBA', 'Home', 1),
      ('t2', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-miss', 'basketball', 'Surprise Active', '2026-10-01T00:00:00.000Z'),
      ('p-dnp', 'basketball', 'Actually Out', '2026-10-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('g1', 'basketball', 'NBA', '2026/27', '2026-12-22T01:00:00.000Z', 'final', 't1', 't2', 110, 100, 'test', '2026-12-22T04:00:00.000Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, played, counts_json, updated_at) VALUES
      ('g1', 'p-miss', 't1', 'test', 24, 1, '{}', '2026-12-22T04:00:00.000Z'),
      ('g1', 'p-dnp', 't1', 'test', 0, 0, '{}', '2026-12-22T04:00:00.000Z');
  `);
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, competition, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
    VALUES ('run-1', 'three-pm-specialist', '6', 'basketball', 'global', '2026/27', '{}', 'h1', 'completed', 'deterministic', 'rules', '2026-12-21T23:00:00.000Z', '2026-12-21T23:00:05.000Z', ?)`).run(
    JSON.stringify({
      projections: [
        {gameId: 'g1', playerId: 'p-miss', playerName: 'Surprise Active', expectedMinutes: 0, injuryStatus: 'out'},
        {gameId: 'g1', playerId: 'p-dnp', playerName: 'Actually Out', expectedMinutes: 0, injuryStatus: 'out'},
        {gameId: 'g1', playerId: 'p-miss', playerName: 'Null Minutes', expectedMinutes: null, injuryStatus: 'unknown'},
      ],
    }),
  );

  const report = findZeroMinutePlayedMisses(db, {season: '2026/27'});
  assert.equal(report.count, 1);
  assert.equal(report.misses[0].playerId, 'p-miss');
  assert.equal(report.misses[0].actualMinutes, 24);
  assert.equal(report.misses[0].recordedStatus, 'out');

  const beforeGame = findZeroMinutePlayedMisses(db, {season: '2026/27', asOf: '2026-12-22T00:00:00.000Z'});
  assert.equal(beforeGame.count, 0, 'outcomes finalized after asOf must not be reported');
  db.close();
});
