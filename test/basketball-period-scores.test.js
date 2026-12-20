'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {listBasketballPeriodScores, replaceBasketballPeriodScores} = require('../server/basketball/period-scores');

test('imports historical basketball quarter scores as normalized result facts', () => {
  const db = openDb(':memory:');
  const batch = {
    sport: 'basketball',
    league: 'EuroLeague',
    season: '2026/27',
    provider: 'flashscore-web',
    fetchedAt: '2026-12-05T12:00:00.000Z',
    teams: [
      {providerTeamId: 'home', name: 'Home Club'},
      {providerTeamId: 'away', name: 'Away Club'},
    ],
    games: [{
      providerGameId: 'flashscore-bb-1',
      scheduledAt: '2026-12-05T10:00:00.000Z',
      status: 'final',
      homeProviderTeamId: 'home',
      awayProviderTeamId: 'away',
      homeScore: 86,
      awayScore: 80,
      periodScores: {home: [22, 20, 21, 23], away: [18, 21, 20, 21]},
      playerLines: [],
    }],
  };
  const result = importBasketballBatch(db, batch);
  assert.equal(result.finalGamesSeen, 1);
  const gameId = db.prepare("SELECT id FROM games WHERE league = 'EuroLeague' AND season = '2026/27'").get().id;
  const rows = listBasketballPeriodScores(db, {gameId, league: 'EuroLeague', season: '2026/27'});
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map(row => [row.periodKey, row.homePoints, row.awayPoints]), [
    ['q1', 22, 18], ['q2', 20, 21], ['q3', 21, 20], ['q4', 23, 21],
  ]);
  db.close();
});

test('does not store missing period scores as zero', () => {
  const db = openDb(':memory:');
  const {normalizePeriodScores} = require('../server/basketball/period-scores');
  assert.deepEqual(normalizePeriodScores({home: [null, 20], away: [18, '']}), []);
  assert.deepEqual(normalizePeriodScores({home: [0, 20], away: [18, 21]}).map(row => [row.homePoints, row.awayPoints]), [[0, 18], [20, 21]]);
  db.close();
});

test('keeps known period scores when a later refresh is partial', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('partial-home', 'basketball', 'EuroLeague', 'Partial Home', 1),
      ('partial-away', 'basketball', 'EuroLeague', 'Partial Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('partial-game', 'basketball', 'EuroLeague', '2026/27', '2026-12-05T10:00:00.000Z', 'final',
        'partial-home', 'partial-away', 'flashscore-web', '2026-12-05T12:00:00.000Z');
  `);
  replaceBasketballPeriodScores(db, {
    gameId: 'partial-game', provider: 'flashscore-web', updatedAt: '2026-12-05T12:00:00.000Z',
    periodScores: {home: [22, 20, 21, 23], away: [18, 21, 20, 21]},
  });
  replaceBasketballPeriodScores(db, {
    gameId: 'partial-game', provider: 'flashscore-web', updatedAt: '2026-12-05T12:05:00.000Z',
    periodScores: {home: [24, 19], away: [20, 22]},
  });
  const rows = listBasketballPeriodScores(db, {gameId: 'partial-game'});
  assert.deepEqual(rows.map(row => [row.periodKey, row.homePoints, row.awayPoints]), [
    ['q1', 24, 20], ['q2', 19, 22], ['q3', 21, 20], ['q4', 23, 21],
  ]);
  db.close();
});
