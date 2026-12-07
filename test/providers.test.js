'use strict';
// Provider normalisation runs on saved response shapes; the sync runs end to end against a fake API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {openDb, readSport, countPlayers} = require('../server/db');
const {toDataset} = require('../server/dataset');
const {syncSport} = require('../server/sync');
const {ConfigError} = require('../server/providers');
const {ApiError, BudgetError} = require('../server/providers/http');
const fb = require('../server/providers/api-football');
const nba = require('../server/providers/api-nba');

const FB = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'api-football.json'), 'utf8'));
const NBA = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'api-nba.json'), 'utf8'));

// Serves saved responses by path and query. Records every call so tests can check headers and URLs.
function fakeFetch(fixtures, calls = [], override = {}) {
  return async (url, opts) => {
    const u = new URL(url);
    const key = u.pathname + u.search;
    calls.push({url, apiKey: opts.headers['x-apisports-key']});
    if (override[key]) return {ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(override[key]))};
    const body = fixtures[key];
    if (!body) return {ok: false, status: 404, json: async () => ({})};
    return {ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body))};
  };
}

const FB_ENV = {PSL_FOOTBALL_SOURCE: 'api-football', PSL_API_FOOTBALL_KEY: 'test-key-123',
  PSL_FOOTBALL_LEAGUE: '39', PSL_FOOTBALL_SEASON: '2026'};
const NBA_ENV = {PSL_BASKETBALL_SOURCE: 'api-nba', PSL_API_NBA_KEY: 'nba-test-key', PSL_BASKETBALL_LEAGUE: 'standard',
  PSL_BASKETBALL_SEASON: '2026'};
const QUIET = {log: () => {}, now: new Date('2026-11-20T12:00:00Z')};

// ---- API-Football normalisation -------------------------------------------------------------------

test('football: teams and finished fixtures come from the saved list', () => {
  const teams = fb.normTeams(FB['/teams?league=39&season=2026'].response);
  assert.deepEqual(teams.map(t => [t.id, t.name]), [['fbt-33', 'Harbor FC'], ['fbt-34', 'Northgate Rovers'], ['fbt-35', 'Eastbridge City']]);
  const fixtures = FB['/fixtures?league=39&season=2026'].response.map(fb.normFixture);
  assert.deepEqual(fixtures.filter(f => ['FT', 'AET', 'PEN'].includes(f.status)).map(f => f.id), [101, 102, 103]);
});

test('football: match 101 keeps players who played and skips the unused substitute', () => {
  const lines = fb.normFixturePlayers(FB['/fixtures/players?fixture=101'].response);
  assert.deepEqual(lines.map(l => l.playerId).sort(), ['fb-7', 'fb-8', 'fb-9']);
  const ana = lines.find(l => l.playerId === 'fb-7');
  assert.equal(ana.pos, 'FW');
  assert.equal(ana.rating, 7.8);
  assert.equal(ana.counts.apps, 1);
  assert.equal(ana.counts.min, 90);
  assert.equal(ana.counts.sh, 4);
  assert.equal(ana.counts.sot, 2);
  assert.equal(ana.counts.pa, 30);
  assert.equal(ana.counts.pcomp, 24);
  assert.equal(ana.counts.sv, 0);
  assert.equal(ana.counts.sotf, 0);
  assert.equal(ana.counts.sob, null, 'shots outside the box are not in the feed');
  assert.equal(ana.counts.xgT, null, 'xG is not in the feed');
  assert.equal(ana.counts.awatt, null, 'aerial duels are not in the feed');
});

test('football: a goalkeeper gets saves and no shots-faced value', () => {
  const lines = fb.normFixturePlayers(FB['/fixtures/players?fixture=101'].response);
  const gk = lines.find(l => l.playerId === 'fb-8');
  assert.equal(gk.pos, 'GK');
  assert.equal(gk.counts.sv, 3);
  assert.equal(gk.counts.sotf, null);
});

test('football: a pass accuracy above the pass total is read as a percentage', () => {
  const lines = fb.normFixturePlayers(FB['/fixtures/players?fixture=102'].response);
  assert.equal(lines.find(l => l.playerId === 'fb-9').counts.pcomp, 24);   // 60% of 40 passes
  assert.equal(lines.find(l => l.playerId === 'fb-13').pos, 'GK');        // position code "G"
  assert.equal(lines.find(l => l.playerId === 'fb-13').counts.sv, 4);
});

test('football: pass completion helper', () => {
  assert.equal(fb.completedPasses(50, 42), 42);
  assert.equal(fb.completedPasses(40, 60), 24);
  assert.equal(fb.completedPasses(10, 150), 10);
  assert.equal(fb.completedPasses(0, 0), 0);
  assert.equal(fb.completedPasses(undefined, undefined), 0);
});

test('football: position codes and names both map', () => {
  assert.equal(fb.footballPos('G'), 'GK');
  assert.equal(fb.footballPos('Midfielder'), 'MF');
  assert.equal(fb.footballPos('Attacker'), 'FW');
  assert.equal(fb.footballPos('Winger'), null);
});

test('football: squad ages are keyed by the stored player id', () => {
  const ages = fb.normSquadAges(FB['/players/squads?team=35'].response);
  assert.deepEqual(ages, {'fb-10': 22, 'fb-13': 33});
});

// ---- API-NBA normalisation ------------------------------------------------------------------------

test('nba: minutes parse from "MM:SS", plain numbers, or nothing', () => {
  assert.equal(nba.parseMinutes('34:15'), 34);
  assert.equal(nba.parseMinutes('28:40'), 29);
  assert.equal(nba.parseMinutes(12), 12);
  assert.equal(nba.parseMinutes('15'), 15);
  assert.equal(nba.parseMinutes(null), 0);
  assert.equal(nba.parseMinutes(''), 0);
});

test('nba: positions map onto the five page positions', () => {
  assert.equal(nba.nbaPos('G'), 'PG');
  assert.equal(nba.nbaPos('G-F'), 'SG');
  assert.equal(nba.nbaPos('C'), 'C');
  assert.equal(nba.nbaPos('C-F'), 'PF');
  assert.equal(nba.nbaPos('XYZ'), null);
});

test('nba: only franchise teams and finished games are kept', () => {
  const teams = nba.normTeams(NBA['/teams?league=standard'].response);
  assert.deepEqual(teams.map(t => t.id), ['bbt-1', 'bbt-2']);
  const games = NBA['/games?league=standard&season=2026'].response.map(nba.normGame);
  assert.deepEqual(games.map(g => g.finished), [true, true, false]);
});

test('nba: game 501 keeps the three players who played and maps their counts', () => {
  const lines = nba.normGameStats(NBA['/players/statistics?game=501'].response);
  assert.deepEqual(lines.map(l => l.playerId), ['bb-21', 'bb-31', 'bb-32']);
  const rae = lines[0];
  assert.equal(rae.teamId, 'bbt-1');
  assert.equal(rae.pos, 'PG');
  assert.equal(rae.counts.gp, 1);
  assert.equal(rae.counts.min, 34);
  assert.equal(rae.counts.fgm, 9);
  assert.equal(rae.counts.tpm, 3);
  assert.equal(rae.counts.reb, 4);
  assert.equal(rae.counts.tov, 3);
  assert.equal(lines[2].pos, 'SG');
});

// ---- Sync end to end against a fake API -----------------------------------------------------------

test('football sync: stores teams, players and splits from the saved responses', async () => {
  const db = openDb(':memory:');
  const calls = [];
  const r = await syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, calls), ...QUIET});
  assert.equal(r.coverage.matches, 3);
  assert.equal(r.coverage.finished, 3);
  assert.equal(countPlayers(db, 'football'), 5);

  const ds = toDataset(readSport(db, 'football'));
  assert.equal(ds.source, 'API-Football');
  assert.equal(ds.season, '2026/27');
  assert.deepEqual(ds.coverage, {matches: 3, finished: 3});
  assert.deepEqual(ds.teams.map(t => t.games), [2, 2, 2]);

  const ana = ds.players.find(p => p.id === 'fb-7');
  assert.equal(ana.age, 24);
  assert.equal(ana.form, null, 'fewer than five rated matches');
  assert.equal(ana.vs['fbt-34'].min, 90);
  assert.equal(ana.vs['fbt-35'].min, 60);
  assert.equal(ana.counts.min, 150);
  assert.equal(ana.counts.g, 1);
  assert.equal(ana.counts.a, 1);
  assert.equal(ana.counts.sob, null, 'a missing stat stays missing in the season total');

  const ben = ds.players.find(p => p.id === 'fb-8');
  assert.equal(ben.counts.sv, 8);
  assert.equal(ben.vs['fbt-35'].sv, 5);
});

test('football sync: the key goes in a header, never in a URL', async () => {
  const db = openDb(':memory:');
  const calls = [];
  await syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, calls), ...QUIET});
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.equal(c.apiKey, 'test-key-123');
    assert.ok(!c.url.includes('test-key-123'));
  }
});

test('football sync: a second run in the same day makes no requests (answers come from the cache)', async () => {
  const db = openDb(':memory:');
  await syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, []), ...QUIET});
  const calls = [];
  const r = await syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, calls), ...QUIET});
  assert.equal(calls.length, 0);
  assert.equal(r.coverage.matches, 3);
});

test('football sync: stops at the daily limit and keeps the matches it has', async () => {
  const db = openDb(':memory:');
  const calls = [];
  // teams, three squads, the fixture list, then the first match; the second match is over the limit
  const env = {...FB_ENV, PSL_DAILY_REQUEST_LIMIT: '6'};
  const r = await syncSport(db, 'football', {env, fetchImpl: fakeFetch(FB, calls), ...QUIET});
  assert.equal(r.stopped, true);
  assert.equal(r.coverage.matches, 1);
  assert.equal(calls.length, 6);
});

test('football sync: when the limit hits before any match, the existing data is kept', async () => {
  const db = openDb(':memory:');
  const env = {...FB_ENV, PSL_DAILY_REQUEST_LIMIT: '3'};
  const logs = [];
  const r = await syncSport(db, 'football', {env, fetchImpl: fakeFetch(FB, []), log: m => logs.push(m), now: QUIET.now});
  assert.equal(r, null);
  assert.equal(countPlayers(db, 'football'), 0);
  assert.match(logs.join('\n'), /Existing data is kept/);
});

test('football sync: an error body with a key message is an ApiError that does not echo the key', async () => {
  const db = openDb(':memory:');
  const bad = {'/teams?league=39&season=2026': {errors: {token: 'Invalid API key'}, results: 0, response: []}};
  await assert.rejects(
    syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, [], bad), ...QUIET}),
    err => err instanceof ApiError && !err.message.includes('test-key-123'));
});

test('football sync: a request-limit body stops cleanly and keeps the existing data', async () => {
  const db = openDb(':memory:');
  await syncSport(db, 'football', {env: {}, ...QUIET});            // sample data already stored
  const limited = {'/teams?league=39&season=2026': {errors: {requests: 'You have reached the request limit'}, results: 0, response: []}};
  const logs = [];
  const r = await syncSport(db, 'football', {env: FB_ENV, fetchImpl: fakeFetch(FB, [], limited), log: m => logs.push(m), now: QUIET.now});
  assert.equal(r, null);
  assert.equal(countPlayers(db, 'football'), 108);
  assert.match(logs.join('\n'), /daily request limit/);
});

test('a BudgetError is an error type of its own', () => {
  assert.ok(new BudgetError('x') instanceof Error);
  assert.equal(new BudgetError('x').name, 'BudgetError');
});

test('football sync: no key means nothing is requested', async () => {
  const db = openDb(':memory:');
  const calls = [];
  await assert.rejects(
    syncSport(db, 'football', {env: {PSL_FOOTBALL_SOURCE: 'api-football', PSL_FOOTBALL_LEAGUE: '39'},
      fetchImpl: fakeFetch(FB, calls), ...QUIET}),
    err => err instanceof ConfigError && /PSL_API_FOOTBALL_KEY/.test(err.message));
  assert.equal(calls.length, 0);
});

test('basketball sync: stores players and per-game splits from the saved responses', async () => {
  const db = openDb(':memory:');
  const r = await syncSport(db, 'basketball', {env: NBA_ENV, fetchImpl: fakeFetch(NBA, []), ...QUIET});
  assert.equal(r.coverage.matches, 2);
  const ds = toDataset(readSport(db, 'basketball'));
  assert.equal(ds.source, 'API-NBA');
  assert.deepEqual(ds.teams.map(t => [t.id, t.games]), [['bbt-1', 2], ['bbt-2', 2]]);
  const rae = ds.players.find(p => p.id === 'bb-21');
  assert.equal(rae.counts.gp, 2);
  assert.equal(rae.points, 37);
  assert.equal(rae.counts.min, 64);
  assert.equal(rae.counts.reb, 6);
  assert.equal(rae.form, null);
  assert.equal(rae.trend, null);
  assert.equal(ds.players.find(p => p.id === 'bb-22'), undefined, 'a player who did not play is not stored');
});

test('sample sync stores the built-in league and needs no key', async () => {
  const db = openDb(':memory:');
  const r = await syncSport(db, 'football', {env: {}, ...QUIET});
  assert.equal(r.players, 108);
  assert.equal(toDataset(readSport(db, 'football')).source, 'sample');
});
