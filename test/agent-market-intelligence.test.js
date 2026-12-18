'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {listAgentFindings} = require('../server/agents/evidence');
const {analyzeMovement, runMarketIntelligenceAgent} = require('../server/agents/market-intelligence');

function seedMarket(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('market-home', 'basketball', 'NBA', 'Market Home', 1), ('market-away', 'basketball', 'NBA', 'Market Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES ('market-player', 'basketball', 'Market Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('market-game', 'basketball', 'NBA', '2026/27', '2026-12-18T04:00:00.000Z', 'scheduled', 'market-home', 'market-away', 'fixture', '2026-12-17T23:00:00.000Z');
  `);
  importMarketLines(db, {provider: 'stake', capturedAt: '2026-12-17T22:00:00.000Z', now: '2026-12-17T22:00:00.000Z', rows: [{gameId: 'market-game', playerId: 'market-player', scope: 'player', market: 'points', selection: 'over', line: 20.5, odds: 1.9}]});
  importMarketLines(db, {provider: 'stake', capturedAt: '2026-12-17T23:30:00.000Z', now: '2026-12-17T23:30:00.000Z', rows: [{gameId: 'market-game', playerId: 'market-player', scope: 'player', market: 'points', selection: 'over', line: 22.5, odds: 1.75}]});
}

test('market intelligence identifies line and price movement', () => {
  const findings = analyzeMovement([
    {gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 20.5, odds: 1.9, capturedAt: '2026-12-17T22:00:00Z'},
    {gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 22.5, odds: 1.75, capturedAt: '2026-12-17T23:00:00Z'},
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].findingType, 'LINE_MOVED');
  assert.equal(findings[0].movement.snapshots, 2);
  const crossProvider = analyzeMovement([
    {provider: 'stake', gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 20.5, odds: 1.9, capturedAt: '2026-12-17T22:00:00Z'},
    {provider: 'other', gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 22.5, odds: 1.7, capturedAt: '2026-12-17T23:00:00Z'},
  ]);
  assert.equal(crossProvider.some(item => item.findingType === 'PROVIDER_COVERAGE'), true);
  assert.equal(crossProvider.some(item => item.findingType === 'LINE_MOVED'), false);
  assert.equal(crossProvider.some(item => item.findingType === 'PROVIDER_DISAGREEMENT'), true);
  const under = analyzeMovement([
    {provider: 'stake', gameId: 'g', playerId: 'p', market: 'points', selection: 'under', line: 20.5, underOdds: 1.8, overOdds: 2.2, capturedAt: '2026-12-17T22:00:00Z'},
    {provider: 'stake', gameId: 'g', playerId: 'p', market: 'points', selection: 'under', line: 20.5, underOdds: 1.4, overOdds: 2.3, capturedAt: '2026-12-17T23:00:00Z'},
  ]);
  assert.equal(under[0].findingType, 'PRICE_MOVED');
  const missingOdds = analyzeMovement([
    {provider: 'stake', gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 20.5, odds: null, capturedAt: '2026-12-17T22:00:00Z'},
    {provider: 'stake', gameId: 'g', playerId: 'p', market: 'points', selection: 'over', line: 20.5, odds: 1.8, capturedAt: '2026-12-17T23:00:00Z'},
  ]);
  assert.equal(missingOdds.length, 0);
});

test('market intelligence persists point-in-time movement findings', () => {
  const db = openDb(':memory:');
  seedMarket(db);
  const result = runMarketIntelligenceAgent(db, {season: '2026/27', now: '2026-12-18T00:00:00.000Z'});
  assert.equal(result.status, 'completed');
  assert.equal(result.result.snapshots, 2);
  assert.equal(result.result.findings, 1);
  const findings = listAgentFindings(db, {agentRunId: result.id});
  assert.equal(findings[0].findingType, 'LINE_MOVED');
  db.close();
});
