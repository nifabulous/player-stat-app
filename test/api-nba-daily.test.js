'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {payloadHash} = require('../server/canonical-store');
const {probeApiNba, fetchApiNbaBatch} = require('../server/providers/api-nba-daily');

function makeClient() {
  const calls = [];
  const responses = {
    '/teams': {response: [{id: 1, name: 'Home Team', nbaFranchise: true}, {id: 2, name: 'Away Team', nbaFranchise: true}]},
    '/games': {response: [
      {id: 10, date: {start: '2026-11-24T00:00:00.000Z'}, teams: {home: {id: 1}, visitors: {id: 2}}, scores: {home: {total: 20}, visitors: {total: 18}}, status: {short: 3, long: 'Finished'}},
      {id: 11, date: {start: '2026-11-25T00:00:00.000Z'}, teams: {home: {id: 1}, visitors: {id: 2}}, scores: {home: {total: null}, visitors: {total: null}}, status: {short: 1, long: 'Not Started'}},
    ]},
    '/players/statistics': {response: [
      {player: {id: 21, firstname: 'Rae', lastname: 'Donovan'}, team: {id: 1}, points: 20, pos: null, min: '30:00', fgm: 7, fga: 10, ftm: 4, fta: 4, tpm: 2, tpa: 3, totReb: 5, assists: 4, steals: 1, blocks: 0, turnovers: 2},
      {player: {id: 31, firstname: 'Ivo', lastname: 'Brandt'}, team: {id: 2}, points: 18, pos: 'C', min: '30:00', fgm: 6, fga: 10, ftm: 4, fta: 5, tpm: 1, tpa: 2, totReb: 6, assists: 3, steals: 0, blocks: 1, turnovers: 2},
    ]},
  };
  return {calls, async get(endpoint, params) {calls.push({endpoint, params}); return JSON.parse(JSON.stringify(responses[endpoint] || {response: []}));}};
}

test('probes API-NBA without exposing credentials', async () => {
  const client = makeClient();
  const result = await probeApiNba({client, league: 'standard'});
  assert.equal(result.ok, true);
  assert.equal(client.calls.length, 1);
});

test('normalizes fixtures and only fetches final-game player stats', async () => {
  const client = makeClient();
  const batch = await fetchApiNbaBatch({client, league: 'standard', season: '2026', requestedDate: null, now: '2026-11-24T09:00:00.000Z'});
  assert.equal(batch.season, '2026/27');
  assert.deepEqual(batch.games.map(game => game.status), ['final', 'scheduled']);
  assert.equal(batch.games[0].homeScore, 20);
  assert.equal(batch.games[0].playerLines.length, 2);
  assert.equal(batch.games[0].playerLines[0].rawPosition, null);
  assert.equal(client.calls.filter(call => call.endpoint === '/players/statistics').length, 1);
});

test('skips unchanged final games when the stored payload hash matches', async () => {
  const client = makeClient();
  const rawFinal = {
    id: 10,
    date: {start: '2026-11-24T00:00:00.000Z'},
    teams: {home: {id: 1}, visitors: {id: 2}},
    scores: {home: {total: 20}, visitors: {total: 18}},
    status: {short: 3, long: 'Finished'},
  };
  await fetchApiNbaBatch({client, league: 'standard', season: '2026', existingGameSources: new Map([
    ['10', {status: 'final', payloadHash: payloadHash(rawFinal)}],
  ])});
  assert.equal(client.calls.filter(call => call.endpoint === '/players/statistics').length, 0);
});

test('positions-only requests refresh final-game player evidence', async () => {
  const client = makeClient();
  const rawFinal = {
    id: 10,
    date: {start: '2026-11-24T00:00:00.000Z'},
    teams: {home: {id: 1}, visitors: {id: 2}},
    scores: {home: {total: 20}, visitors: {total: 18}},
    status: {short: 3, long: 'Finished'},
  };
  await fetchApiNbaBatch({client, league: 'standard', season: '2026', positionsOnly: true, existingGameSources: new Map([
    ['10', {status: 'final', payloadHash: payloadHash(rawFinal)}],
  ])});
  assert.equal(client.calls.filter(call => call.endpoint === '/players/statistics').length, 1);
});
