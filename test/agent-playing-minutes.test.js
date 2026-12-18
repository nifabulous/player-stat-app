'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {putAvailabilityEvidence} = require('../server/prediction-queries');
const {listAgentFindings} = require('../server/agents/evidence');
const {assess, runPlayingMinutesAgent} = require('../server/agents/playing-minutes');

function seedMinutes(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('minutes-home', 'basketball', 'NBA', 'Minutes Home', 1), ('minutes-away', 'basketball', 'NBA', 'Minutes Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('minutes-player', 'basketball', 'Minutes Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('minutes-game', 'basketball', 'NBA', '2026/27', '2026-12-18T04:00:00.000Z', 'scheduled', 'minutes-home', 'minutes-away', 'fixture', '2026-12-17T23:00:00.000Z'),
        ('minutes-history-1', 'basketball', 'NBA', '2026/27', '2026-12-15T04:00:00.000Z', 'final', 'minutes-home', 'minutes-away', 'fixture', '2026-12-15T07:00:00.000Z'),
        ('minutes-history-2', 'basketball', 'NBA', '2026/27', '2026-12-16T04:00:00.000Z', 'final', 'minutes-home', 'minutes-away', 'fixture', '2026-12-16T07:00:00.000Z'),
        ('minutes-history-3', 'basketball', 'NBA', '2026/27', '2026-12-17T04:00:00.000Z', 'final', 'minutes-home', 'minutes-away', 'fixture', '2026-12-17T07:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('minutes-run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('minutes-prediction', 'minutes-run', 'minutes-game', 'minutes-player', '2026-12-17T22:00:00.000Z', '2026-12-17T22:00:00.000Z', '{"teamId":"minutes-home"}', '{"estimate":30,"lower":25,"upper":35}', '{}', '{}');
  `);
  const insertLine = db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, updated_at)
    VALUES (?, ?, ?, 'fixture', ?, 'PG', ?, 10, '{}', ?)`);
  [['minutes-history-1', 1, 28, '2026-12-15T07:00:00.000Z'], ['minutes-history-2', 0, 31, '2026-12-16T07:00:00.000Z'], ['minutes-history-3', 1, 24, '2026-12-17T07:00:00.000Z']]
    .forEach(([gameId, started, minutes, updatedAt]) => insertLine.run(gameId, 'minutes-player', 'minutes-home', started, minutes, updatedAt));
  putAvailabilityEvidence(db, {gameId: 'minutes-game', playerId: 'minutes-player', status: 'questionable', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, payload: {detail: 'restriction'}});
}

test('playing minutes agent preserves baseline and produces a bounded challenger', () => {
  const db = openDb(':memory:');
  const result = assess({predictionId: 'p', gameId: 'g', playerId: 'minutes-player', playerName: 'Minutes Player', minutes: {estimate: 30}, snapshot: {
    minutesSemantics: 'conditional-on-playing', playProbability: 0.8, availability: {status: 'questionable'},
  }},
    [{gameId: 'h1', minutes: 28, started: 1}, {gameId: 'h2', minutes: 31, started: 0}, {gameId: 'h3', minutes: 24, started: 1}],
    {id: 3, status: 'questionable', source: 'espn-injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, expectedRole: null, starterStatus: 'unknown'});
  assert.equal(result.baselineMinutes, 30);
  assert.equal(result.revisedMinutes, 24);
  assert.equal(result.lowerMinutes, 0);
  assert.equal(result.upperMinutes >= result.revisedMinutes, true);
  assert.equal(result.playProbability, 0.8);
  assert.equal(result.minutesBasis, 'forecast-participation-mixture');
  const lowProbability = assess({predictionId: 'p', gameId: 'g', playerId: 'minutes-player', playerName: 'Minutes Player', minutes: {estimate: 30}, snapshot: {
    minutesSemantics: 'conditional-on-playing', playProbability: 0.1, availability: {status: 'questionable'},
  }}, [{gameId: 'h1', minutes: 28, started: 1}],
  {id: 6, status: 'questionable', source: 'espn-injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, expectedRole: null, starterStatus: 'unknown'});
  assert.equal(lowProbability.revisedMinutes, 3);
  assert.equal(result.findings[0].findingType, 'MINUTES_RESTRICTION_QUESTIONABLE');
  const unverified = assess({predictionId: 'p', gameId: 'g', playerId: 'minutes-player', playerName: 'Minutes Player', minutes: {estimate: 30}},
    [{gameId: 'h1', minutes: 28, started: 1}],
    {id: 5, status: 'questionable', source: 'espn-injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, expectedRole: null, starterStatus: 'unknown'});
  assert.equal(unverified.revisedMinutes, 30);
  assert.equal(unverified.minutesBasis, 'unverified-forecast-semantics');
  const unknown = assess({predictionId: 'p', gameId: 'g', playerId: 'minutes-player', playerName: 'Minutes Player', minutes: {estimate: 30}},
    [{gameId: 'h1', minutes: 28, started: 1}], null);
  assert.equal(unknown.playProbability, null);
  assert.equal(unknown.minutesBasis, 'unknown-availability');
  const out = assess({predictionId: 'p', gameId: 'g', playerId: 'minutes-player', playerName: 'Minutes Player', minutes: {estimate: 30}, snapshot: {
    minutesSemantics: 'conditional-on-playing', playProbability: 0.8, availability: {status: 'out'},
  }},
    [{gameId: 'h1', minutes: 28, started: 1}],
    {id: 4, status: 'out', source: 'espn-injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, expectedRole: null, starterStatus: 'unknown'});
  assert.equal(out.revisedMinutes, 0);
  assert.equal(out.upperMinutes, 0);
  db.close();
});

test('playing minutes agent persists rotation evidence and findings without rewriting forecasts', () => {
  const db = openDb(':memory:');
  seedMinutes(db);
  db.prepare("UPDATE player_game_lines SET updated_at = '2026-12-18T00:30:00.000Z' WHERE game_id = 'minutes-history-3'").run();
  db.prepare("UPDATE games SET updated_at = '2026-12-18T00:30:00.000Z' WHERE id = 'minutes-history-2'").run();
  const forecast = JSON.stringify({estimate: 30, lower: 25, upper: 35});
  db.prepare("UPDATE player_predictions SET feature_snapshot_json = ?, minutes_json = ? WHERE id = 'minutes-prediction'")
    .run(JSON.stringify({teamId: 'minutes-home', minutesSemantics: 'conditional-on-playing', playProbability: 0.8, availability: {status: 'questionable'}}), forecast);
  const result = runPlayingMinutesAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.analyzed, 1);
  assert.equal(result.result.assessments[0].baselineMinutes, 30);
  assert.equal(result.result.assessments[0].revisedMinutes, 24);
  assert.equal(result.result.assessments[0].gamesRead, 1);
  assert.equal(db.prepare('SELECT minutes_json AS value FROM player_predictions WHERE id = ?').get('minutes-prediction').value, forecast);
  const findings = listAgentFindings(db, {agentRunId: result.id});
  assert.equal(findings.some(finding => finding.findingType === 'MINUTES_RESTRICTION_QUESTIONABLE' && finding.evidenceIds.length === 1), true);
  assert.equal(db.prepare('SELECT source_url AS sourceUrl FROM agent_evidence WHERE agent_run_id = ? AND source_url IS NOT NULL LIMIT 1').get(result.id).sourceUrl, 'https://nba.test/injuries');
  db.close();
});

test('playing minutes finding references follow namespaced evidence IDs across runs', () => {
  const db = openDb(':memory:');
  seedMinutes(db);
  const first = runPlayingMinutesAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  const second = runPlayingMinutesAgent(db, {season: '2026/27', now: '2026-12-18T00:05:00.000Z'});
  assert.notEqual(first.id, second.id);
  const firstEvidence = db.prepare('SELECT id FROM agent_evidence WHERE agent_run_id = ?').all(first.id).map(row => row.id);
  const secondEvidence = db.prepare('SELECT id FROM agent_evidence WHERE agent_run_id = ?').all(second.id).map(row => row.id);
  const secondFinding = db.prepare('SELECT evidence_ids_json AS evidenceIds FROM agent_findings WHERE agent_run_id = ? AND finding_type LIKE \'MINUTES_RESTRICTION_%\'').get(second.id);
  const referenced = JSON.parse(secondFinding.evidenceIds);
  assert.equal(referenced.length, 1);
  assert.equal(firstEvidence.includes(referenced[0]), false);
  assert.equal(secondEvidence.includes(referenced[0]), true);
  db.close();
});
