'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {BASKETBALL_OPTIONAL_KEYS} = require('../server/keys');
const {assertNormalizedNbaBatch} = require('../server/nba-batch');
const {deriveBasketballStats} = require('../server/basketball-stats');

test('basketball raw counts include personal fouls and first-quarter points', () => {
  assert.ok(BASKETBALL_OPTIONAL_KEYS.includes('pf'));
  assert.ok(BASKETBALL_OPTIONAL_KEYS.includes('q1pts'));
  const batch = assertNormalizedNbaBatch({
    sport: 'basketball', league: 'NBA', season: '2026/27', provider: 'fixture',
    fetchedAt: '2026-11-24T09:00:00.000Z', requestedDate: null,
    teams: [{providerTeamId: 'home', name: 'Home'}, {providerTeamId: 'away', name: 'Away'}],
    games: [{
      providerGameId: 'game', scheduledAt: '2026-11-24T00:00:00.000Z', status: 'final',
      homeProviderTeamId: 'home', awayProviderTeamId: 'away', homeScore: 100, awayScore: 98,
      playerLines: [{
        providerPlayerId: 'player', providerName: 'Player', providerTeamId: 'home',
        minutes: 30, points: 22, counts: {
          gp: 1, min: 30, fga: 14, fgm: 8, tpa: 5, tpm: 2, fta: 4, ftm: 4,
          reb: 7, ast: 5, stl: 1, blk: 1, tov: 2, pf: 3, q1pts: 6,
        },
      }],
    }],
  });
  assert.equal(batch.games[0].playerLines[0].counts.pf, 3);
  assert.equal(batch.games[0].playerLines[0].counts.q1pts, 6);
});

test('derived basketball markets are calculated from raw player counts', () => {
  assert.deepEqual(deriveBasketballStats({
    points: 22,
    counts: {reb: 7, ast: 5, stl: 1, blk: 1, tov: 2, pf: 3, q1pts: 6},
  }), {
    points: 22, rebounds: 7, assists: 5, steals: 1, blocks: 1, turnovers: 2,
    personalFouls: 3, firstQuarterPoints: 6, pointsRebounds: 29, pointsAssists: 27, pra: 34,
    assistsRebounds: 12, stealsBlocks: 2,
  });
});

test('derived points plus assists is missing when either component is missing', () => {
  assert.equal(deriveBasketballStats({points: 22, counts: {ast: 5}}).pointsAssists, 27);
  assert.equal(deriveBasketballStats({points: 22, counts: {ast: null}}).pointsAssists, null);
});
