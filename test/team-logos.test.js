'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb, readSport} = require('../server/db');
const {fetchEspnTeamLogos, listTeamLogos} = require('../server/team-logos');
const {parseArgs} = require('../server/fetch-team-logos');

function fixture(db) {
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('team-atl', 'basketball', 'NBA', 'Atlanta Hawks', 1);
  db.prepare('INSERT INTO team_aliases (provider, provider_team_id, season, canonical_team_id, source_url) VALUES (?, ?, ?, ?, ?)').run('espn-schedule', '1', '2026/27', 'team-atl', null);
  db.prepare('INSERT INTO teams (id, sport, idx, name, games) VALUES (?, ?, ?, ?, ?)').run('team-atl', 'basketball', 0, 'Atlanta Hawks', 1);
}

test('imports ESPN basketball logos through existing canonical team aliases', async () => {
  const db = openDb(':memory:');
  fixture(db);
  const result = await fetchEspnTeamLogos({
    db,
    season: '2026/27',
    now: '2026-11-27T20:00:00.000Z',
    fetchImpl: async () => new Response(JSON.stringify({sports: [{leagues: [{teams: [
      {team: {id: '1', displayName: 'Atlanta Hawks', logos: [{href: 'https://a.espncdn.com/atl.png'}], links: [{href: 'https://www.espn.com/nba/team/_/name/atl/atlanta-hawks'}]}},
      {team: {id: '999', displayName: 'Unknown Team', logos: [{href: 'https://a.espncdn.com/unknown.png'}]}},
    ]}]}]}), {status: 200, headers: {'content-type': 'application/json'}}),
  });
  assert.deepEqual(result, {provider: 'espn', matched: 1, skipped: 1, logos: 1});
  assert.deepEqual(listTeamLogos(db), [{teamId: 'team-atl', teamName: 'Atlanta Hawks', provider: 'espn', logoUrl: 'https://a.espncdn.com/atl.png', sourceUrl: 'https://www.espn.com/nba/team/_/name/atl/atlanta-hawks', capturedAt: '2026-11-27T20:00:00.000Z'}]);
  assert.equal(readSport(db, 'basketball').teams[0].logoUrl, 'https://a.espncdn.com/atl.png');
  db.close();
});

test('rejects failed logo responses without changing stored logos', async () => {
  const db = openDb(':memory:');
  fixture(db);
  await assert.rejects(() => fetchEspnTeamLogos({db, fetchImpl: async () => new Response('nope', {status: 503})}), /status 503/);
  assert.equal(listTeamLogos(db).length, 0);
  db.close();
});

test('parses the logo fetch command with a safe HTTPS override', () => {
  assert.deepEqual(parseArgs(['--season', '2026/27', '--base-url', 'https://example.test/teams']), {season: '2026/27', baseUrl: 'https://example.test/teams'});
  assert.throws(() => parseArgs(['--base-url', 'http://example.test']), /HTTPS/);
});
