'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {putAvailabilityEvidence} = require('../server/prediction-queries');
const {listAgentEvidence, listAgentFindings} = require('../server/agents/evidence');
const {researchRows, runNBAResearchAgent} = require('../server/agents/nba-research');

function seedResearch(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('research-home', 'basketball', 'NBA', 'Research Home', 1), ('research-away', 'basketball', 'NBA', 'Research Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('research-out', 'basketball', 'Research Out', '2026-12-01T00:00:00.000Z'),
        ('research-questionable', 'basketball', 'Research Questionable', '2026-12-01T00:00:00.000Z'),
        ('research-conflict', 'basketball', 'Research Conflict', '2026-12-01T00:00:00.000Z'),
        ('research-future', 'basketball', 'Research Future', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('research-game', 'basketball', 'NBA', '2026/27', '2026-12-18T04:00:00.000Z', 'scheduled', 'research-home', 'research-away', 'fixture', '2026-12-17T23:00:00.000Z');
  `);
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-out', status: 'out', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-17T23:00:00.000Z', confidence: 0.9, payload: {detail: 'out'}});
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-questionable', status: 'questionable', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-17T23:30:00.000Z', confidence: 0.9, payload: {detail: 'day-to-day'}});
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-conflict', status: 'out', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-17T23:00:00.000Z', confidence: 0.9, payload: {detail: 'out'}});
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-conflict', status: 'questionable', source: 'team-report', sourceUrl: 'https://team.test/report', observedAt: '2026-12-17T23:00:00.000Z', confidence: 0.7, payload: {detail: 'monitor'}});
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-future', status: 'out', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-18T00:30:00.000Z', confidence: 0.9, payload: {detail: 'future'}});
}

test('NBA research is point-in-time, persists evidence, and produces reviewable findings', () => {
  const db = openDb(':memory:');
  seedResearch(db);
  const before = researchRows(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(before.games.length, 1);
  assert.equal(before.evidence.some(row => row.playerId === 'research-future'), false);
  assert.equal(before.conflicts.length, 1);
  const result = runNBAResearchAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.games, 1);
  assert.equal(result.result.conflicts, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_evidence WHERE agent_run_id = ?').get(result.id).n, 4);
  const findings = listAgentFindings(db, {agentRunId: result.id});
  assert.equal(findings.some(row => row.findingType === 'PLAYER_OUT' && row.severity === 'high'), true);
  assert.equal(findings.some(row => row.findingType === 'PLAYER_QUESTIONABLE'), true);
  assert.equal(findings.some(row => row.findingType === 'CONFLICTING_AVAILABILITY' && row.evidenceIds.length === 2), true);
  assert.equal(findings.some(row => ['PLAYER_OUT', 'PLAYER_QUESTIONABLE'].includes(row.findingType) && row.playerId === 'research-conflict'), false);
  assert.equal(listAgentEvidence(db, {agentRunId: result.id, asOf: '2026-12-18T00:00:00.000Z'}).length, 4);
  const again = runNBAResearchAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(again.id, result.id);
  assert.equal(again.idempotent, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_evidence WHERE agent_run_id = ?').get(result.id).n, 4);
  db.close();
});

test('NBA research can be scoped to a game and bounds the horizon', () => {
  const db = openDb(':memory:');
  seedResearch(db);
  assert.equal(researchRows(db, {season: '2026/27', gameId: 'missing', now: '2026-12-18T00:00:00.000Z'}).games.length, 0);
  db.prepare("UPDATE games SET updated_at = '2026-12-18T00:30:00.000Z' WHERE id = 'research-game'").run();
  assert.equal(researchRows(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'}).games.length, 0);
  db.prepare("UPDATE games SET updated_at = '2026-12-17T23:00:00.000Z' WHERE id = 'research-game'").run();
  assert.throws(() => researchRows(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z', horizonHours: 73}), /between 1 and 72/);
  const result = runNBAResearchAgent(db, {season: '2026/27', gameId: 'research-game', now: '2026-12-18T00:00:00.000Z', horizonHours: 5});
  assert.equal(result.result.games, 1);
  db.close();
});

test('NBA research copies only the current record per player, not the earlier history', () => {
  const db = openDb(':memory:');
  seedResearch(db);
  putAvailabilityEvidence(db, {gameId: 'research-game', playerId: 'research-out', status: 'questionable', source: 'espn-injuries', sourceUrl: 'https://nba.test/injuries', observedAt: '2026-12-17T20:00:00.000Z', confidence: 0.9, payload: {detail: 'earlier'}});
  const result = runNBAResearchAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  const copied = db.prepare("SELECT evidence_json AS json FROM agent_evidence WHERE agent_run_id = ? AND player_id = 'research-out'").all(result.id);
  assert.deepEqual(copied.map(row => JSON.parse(row.json).status), ['out']);
  const findings = listAgentFindings(db, {agentRunId: result.id});
  assert.equal(findings.find(row => row.findingType === 'PLAYER_OUT').evidenceIds.length, 1);
  // Two sources disagree at one instant: the one that is not current is still cited, so it is still copied.
  const conflict = findings.find(row => row.findingType === 'CONFLICTING_AVAILABILITY');
  assert.equal(conflict.evidenceIds.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_evidence WHERE agent_run_id = ? AND player_id = 'research-conflict'").get(result.id).n, 2);
  db.close();
});
