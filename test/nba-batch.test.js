'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeGameStatus,
  assertNormalizedNbaBatch,
} = require('../server/nba-batch');

function line(overrides = {}) {
  return {
    providerPlayerId: 'p-1',
    providerName: 'Example Player',
    providerTeamId: 't-home',
    birthDate: null,
    started: true,
    rawPosition: null,
    positionEvidence: null,
    minutes: 30,
    points: 20,
    counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2},
    rating: null,
    sourceUrl: 'https://example.test/player/p-1',
    ...overrides,
  };
}

function batch(overrides = {}) {
  return {
    sport: 'basketball',
    league: 'NBA',
    season: '2026/27',
    provider: 'fixture-provider',
    fetchedAt: '2026-11-24T09:00:00.000Z',
    requestedDate: '2026-11-24',
    teams: [
      {providerTeamId: 't-home', name: 'Home Team', sourceUrl: 'https://example.test/home'},
      {providerTeamId: 't-away', name: 'Away Team', sourceUrl: 'https://example.test/away'},
    ],
    games: [{
      providerGameId: 'g-1',
      scheduledAt: '2026-11-24T00:00:00.000Z',
      status: 'final',
      homeProviderTeamId: 't-home',
      awayProviderTeamId: 't-away',
      homeScore: 20,
      awayScore: 18,
      sourceUrl: 'https://example.test/game/g-1',
      payload: {id: 'g-1'},
      playerLines: [line(), line({providerPlayerId: 'p-2', providerName: 'Away Player', providerTeamId: 't-away', points: 18})],
    }],
    ...overrides,
  };
}

test('normalizes provider game statuses', () => {
  assert.equal(normalizeGameStatus(1), 'scheduled');
  assert.equal(normalizeGameStatus('scheduled'), 'scheduled');
  assert.equal(normalizeGameStatus(2), 'live');
  assert.equal(normalizeGameStatus(3), 'final');
  assert.equal(normalizeGameStatus(4), 'postponed');
  assert.equal(normalizeGameStatus(5), 'cancelled');
  assert.throws(() => normalizeGameStatus('mystery'), /unsupported game status/);
});

test('accepts scheduled games with no score or player lines', () => {
  const value = batch({games: [{
    providerGameId: 'g-scheduled',
    scheduledAt: '2026-11-25T00:00:00.000Z',
    status: 'scheduled',
    homeProviderTeamId: 't-home',
    awayProviderTeamId: 't-away',
    homeScore: null,
    awayScore: null,
    sourceUrl: 'https://example.test/game/g-scheduled',
    payload: {id: 'g-scheduled'},
    playerLines: [],
  }]});
  assert.equal(assertNormalizedNbaBatch(value).games[0].status, 'scheduled');
});

test('accepts final games with complete scores and both teams represented', () => {
  const value = assertNormalizedNbaBatch(batch());
  assert.equal(value.games[0].playerLines.length, 2);
  assert.equal(value.games[0].playerLines[0].rawPosition, null);
});

test('accepts provider position evidence rows outside game lines', () => {
  const value = assertNormalizedNbaBatch(batch({positionRows: [{
    providerPlayerId: 'p-roster', providerName: 'Roster Player', providerTeamId: 't-home', rawPosition: 'PG',
    sourceUrl: 'https://example.test/player/p-roster',
    positionEvidence: {source: 'official', rawPosition: 'PG', sourceUrl: 'https://example.test/player/p-roster', retrievedAt: '2026-11-24T09:00:00.000Z'},
  }]}));
  assert.equal(value.positionRows[0].positionEvidence.source, 'official');
  assert.equal(value.positionRows[0].rawPosition, 'PG');
});

test('normalizes played and did-not-play states without losing zero-valued stats', () => {
  const value = assertNormalizedNbaBatch(batch({games: [{
    ...batch().games[0],
    playerLines: [line({minutes: 0, points: 0, played: false, availabilityStatus: 'did-not-play', notPlayedReason: "COACH'S DECISION"}), line({providerPlayerId: 'p-2', providerTeamId: 't-away', points: 18})],
  }]}));
  assert.deepEqual(value.games[0].playerLines[0], {
    providerPlayerId: 'p-1', providerName: 'Example Player', providerTeamId: 't-home', birthDate: null,
    started: true, rawPosition: null, positionEvidence: null, minutes: 0, points: 0,
    played: false, availabilityStatus: 'did-not-play', notPlayedReason: "COACH'S DECISION",
    counts: {gp: 1, min: 30, fga: 10, fgm: 7, tpa: 3, tpm: 2, fta: 4, ftm: 4, reb: 5, ast: 4, stl: 1, blk: 0, tov: 2},
    rating: null, sourceUrl: 'https://example.test/player/p-1',
  });
});

test('rejects duplicate game IDs, duplicate player lines, invalid teams, missing final scores, and invalid counts', () => {
  assert.throws(() => assertNormalizedNbaBatch(batch({games: [batch().games[0], {...batch().games[0], sourceUrl: 'https://example.test/game/g-1-copy'}]})), /duplicate provider game ID/);
  assert.throws(() => assertNormalizedNbaBatch(batch({games: [{...batch().games[0], playerLines: [line(), line()]}]})), /duplicate player line/);
  assert.throws(() => assertNormalizedNbaBatch(batch({games: [{...batch().games[0], homeProviderTeamId: 't-third'}]})), /unknown home team/);
  assert.throws(() => assertNormalizedNbaBatch(batch({games: [{...batch().games[0], homeScore: null}]})), /final game must include both scores/);
  assert.throws(() => assertNormalizedNbaBatch(batch({games: [{...batch().games[0], playerLines: [line({counts: {...line().counts, reb: -1}}), line({providerPlayerId: 'p-2', providerTeamId: 't-away'})]}]})), /non-negative finite number/);
});
