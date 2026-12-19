'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines, listMarketLines} = require('../server/market-lines');
const {playerPriceCoverage} = require('../server/market-capture-cycle');
const {normalizeStakeMatches, stakeMatchesFromPayload} = require('../server/providers/stake-sportsbook');

test('market lines persist explicit product, freshness, and observed metadata and exclude cached/estimated rows from closing coverage', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
        ('lal', 'basketball', 'NBA', 'Los Angeles Lakers', 1),
        ('bos', 'basketball', 'NBA', 'Boston Celtics', 1);
      INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
        ('lbj', 'basketball', 'LeBron James', '2026-10-01T00:00:00.000Z');
      INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
        ('g1', 'basketball', 'NBA', '2026/27', '2026-12-20T01:00:00.000Z', 'scheduled', 'lal', 'bos', 'fixture', '2026-12-19T10:00:00.000Z');
    `);

    const sgmPayload = {
      capturedAt: '2026-12-20T00:55:00.000Z',
      games: [{
        title: 'Los Angeles Lakers vs Boston Celtics',
        startsAt: '2026-12-20T01:00:00.000Z',
        scheduled: '2026-12-20T01:00:00.000Z',
        url: 'https://stake.com/sports/basketball/usa/nba/lakers-celtics',
        rows: [
          {player: 'LeBron James', market: 'Points', line: 24.5, over: {odds: 1.85}, under: {odds: 1.95}},
        ],
      }],
    };
    const matches = stakeMatchesFromPayload(sgmPayload);
    assert.equal(matches[0].product, 'sgm');

    const normalized = normalizeStakeMatches(matches, {db, season: '2026/27', capturedAt: '2026-12-20T00:55:00.000Z'});
    assert.equal(normalized.rows.length, 1);
    assert.equal(normalized.rows[0].product, 'sgm');
    assert.equal(normalized.rows[0].observed, true);

    importMarketLines(db, {
      provider: 'stake-sportsbook',
      captureWindow: 'closing',
      capturedAt: '2026-12-20T00:55:00.000Z',
      rows: [
        normalized.rows[0],
        {gameId: 'g1', playerId: 'lbj', market: 'rebounds', line: 7.5, overOdds: 1.9, underOdds: 1.9, product: 'standalone', isFresh: false},
        {gameId: 'g1', playerId: 'lbj', market: 'assists', line: 6.5, overOdds: 1.9, underOdds: 1.9, product: 'standalone', estimated: true},
        {gameId: 'g1', playerId: 'lbj', market: 'threes', line: 2.5, overOdds: 1.9, underOdds: 1.9, product: 'standalone', observed: false},
      ],
      now: '2026-12-20T00:56:00.000Z',
    });

    const listed = listMarketLines(db, {gameId: 'g1', scope: 'player', captureWindow: 'closing'});
    assert.equal(listed.length, 4);
    const pts = listed.find(r => r.market === 'points');
    const reb = listed.find(r => r.market === 'rebounds');
    const ast = listed.find(r => r.market === 'assists');
    assert.equal(pts.product, 'sgm');
    assert.equal(pts.observed, true);
    assert.equal(pts.isFresh, true);
    assert.equal(reb.product, 'standalone');
    assert.equal(reb.isFresh, false);
    assert.equal(ast.observed, false);

    const cov = playerPriceCoverage(db, [{gameId: 'g1', captureWindow: 'closing'}], '2026-12-20T00:57:00.000Z');
    assert.equal(cov.expected, 1);
    assert.equal(cov.covered, 1);
    assert.equal(cov.byProduct.sgm.covered, 1);
    assert.equal(cov.byProduct.standalone.covered, 0);
  } finally {
    db.close();
  }
});
