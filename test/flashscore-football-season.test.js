'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-import');
const {canonicalFlashscoreInput, readFlashscoreOverdueSeasons} = require('../server/football-source-adapters');
const {fetchFlashscoreFootballCompetition} = require('../server/providers/flashscore-football');
const {parseFlashscorePageSeason, pageShowsSeason} = require('../server/providers/flashscore-football-season');
const {main: refreshMain} = require('../server/refresh-flashscore-football');

const AT = Date.parse('2027-04-04T13:00:00Z') / 1000;

// A results page whose heading says `heading` and whose fixtures list one scheduled match.
function page(heading, matchId = 'm1') {
  const tick = '`';
  const fixture = `¬~AA÷${matchId}¬AD÷${AT}¬AB÷1¬PX÷h¬AE÷Home¬PY÷a¬AF÷Away`;
  return `<div class="heading__info">${heading}</div><script>cjs.initialFeeds['results'] = {data: ${tick}${tick}, allEventsCount: 0, seasonId: 188}; `
    + `cjs.initialFeeds['fixtures'] = {data: ${tick}${fixture}${tick}, allEventsCount: 1, seasonId: 188};</script>`;
}

function fakeFetch(pages, calls = []) {
  return async url => {
    calls.push(String(url));
    const hit = Object.entries(pages).find(([part]) => String(url).includes(part));
    return {ok: true, status: 200, text: async () => (hit ? hit[1] : '')};
  };
}

test('reads the season from the page heading in both formats', () => {
  assert.equal(parseFlashscorePageSeason(page('2027')), '2027');
  assert.equal(parseFlashscorePageSeason(page('2026/2027')), '2026/27');
  assert.equal(parseFlashscorePageSeason('<html></html>'), null);
  assert.ok(pageShowsSeason('2026/27', '2026'), 'J1 League is configured by its start year');
  assert.ok(pageShowsSeason('2026/27', '2026/2027'));
  assert.ok(!pageShowsSeason('2027', '2026'));
  assert.ok(!pageShowsSeason(null, '2026'));
});

test('a rolled over season page is filed under the season it shows, not the configured one', async () => {
  let asked;
  const data = await fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', fetchImpl: fakeFetch({'/allsvenskan/results/': page('2027')}),
    existingMatches: season => { asked = season; return []; }, includePlayerStats: false,
  });
  assert.equal(data.season, '2027');
  assert.equal(asked, '2027');
});

test('asking for a season the default page no longer shows reads that season from its own page', async () => {
  const calls = [];
  const data = await fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', season: '2026', includePlayerStats: false,
    fetchImpl: fakeFetch({'/allsvenskan/results/': page('2027'), '/allsvenskan-2026/results/': page('2026')}, calls),
  });
  assert.equal(data.season, '2026');
  assert.ok(calls.some(url => url.includes('/allsvenskan-2026/results/')));
  await assert.rejects(() => fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', season: '2025', fetchImpl: fakeFetch({results: page('2027')}), includePlayerStats: false,
  }), /season 2025 shows 2027/);
});

test('a named season is never taken on trust from a page that does not say which season it is', async () => {
  const silent = page('');
  const data = await fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', season: '2026', includePlayerStats: false,
    fetchImpl: fakeFetch({'/allsvenskan/results/': silent, '/allsvenskan-2026/results/': page('2026')}),
  });
  assert.equal(data.season, '2026');
  await assert.rejects(() => fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', season: '2026', fetchImpl: fakeFetch({results: silent}), includePlayerStats: false,
  }), /season 2026 shows no season/);
});

test('re-importing a misfiled fixture moves the match to its season, and finds what was left overdue', async () => {
  const db = openDb(':memory:');
  const fetchFor = async heading => canonicalFlashscoreInput(await fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', fetchImpl: fakeFetch({results: page(heading)}), includePlayerStats: false,
  }));
  const seasonOfMatches = () => db.prepare(`SELECT s.label, COUNT(*) AS n FROM football_matches m
    JOIN football_seasons s ON s.id = m.season_id GROUP BY s.label`).all().map(row => ({...row}));

  importSourceSeason(db, await fetchFor('2026'));
  assert.deepEqual(seasonOfMatches(), [{label: '2026', n: 1}]);
  // Its date passed while filed under the old season, so that season still needs reading.
  const overdue = today => readFlashscoreOverdueSeasons(db, {competition: 'Allsvenskan', currentSeason: '2027', today});
  assert.deepEqual(overdue('2027-04-10T00:00:00Z'), ['2026']);
  assert.deepEqual(overdue('2027-04-04T20:00:00Z'), []);
  assert.deepEqual(overdue('2027-04-05T06:00:00Z'), ['2026'], "yesterday's fixture is already overdue");
  assert.deepEqual(overdue('2027-09-01T00:00:00Z'), []);

  importSourceSeason(db, await fetchFor('2027'));
  assert.deepEqual(seasonOfMatches(), [{label: '2027', n: 1}]);
  assert.deepEqual(overdue('2027-04-10T00:00:00Z'), []);
  db.close();
});

test('a current season fetch fails when the page does not say which season it is', async () => {
  await assert.rejects(() => fetchFlashscoreFootballCompetition({
    competition: 'allsvenskan', fetchImpl: fakeFetch({results: page('')}), includePlayerStats: false,
  }), /does not say which season/);
});

test('one competition failing does not stop the others, and the run still ends in error', async () => {
  const asked = [];
  await assert.rejects(() => refreshMain(['--competition', 'mls,allsvenskan'], {}, () => {}, {
    openDatabase: () => ({close() {}, prepare: () => ({get: () => undefined})}),
    overdueSeasons: () => [],
    fetchCompetition: async options => {
      asked.push(options.competition);
      if (options.competition === 'mls') throw new Error('page changed');
      return {season: '2027'};
    },
    importDataset: () => ({}),
  }), /mls: page changed/);
  assert.deepEqual(asked, ['mls', 'allsvenskan']);
});

test('a refusal from the provider stops the whole refresh', async () => {
  const asked = [];
  await assert.rejects(() => refreshMain(['--competition', 'mls,allsvenskan'], {}, () => {}, {
    openDatabase: () => ({close() {}, prepare: () => ({get: () => undefined})}),
    fetchCompetition: async options => { asked.push(options.competition); throw Object.assign(new Error('rate limited'), {status: 429}); },
  }), /rate limited/);
  assert.deepEqual(asked, ['mls']);
});

test('the daily refresh asks for the current season, then finishes overdue ones without stopping on a failure', async () => {
  const asked = [];
  const logs = [];
  const results = [];
  await assert.rejects(() => refreshMain(['--competition', 'mls'], {}, line => logs.push(line), {
    openDatabase: () => ({close() {}, prepare: () => ({get: () => undefined})}),
    overdueSeasons: (db, options) => { assert.equal(options.currentSeason, '2027'); return ['2026', '2025']; },
    fetchCompetition: async options => {
      asked.push(options.season ?? null);
      if (options.season === '2025') throw new Error('gone');
      return {season: options.season || '2027'};
    },
    importDataset: (db, input) => { results.push(input.season); return {}; },
  }), /mls 2025: gone/);
  assert.deepEqual(asked, [null, '2026', '2025']);
  assert.deepEqual(results, ['2027', '2026']);
  assert.ok(logs.some(line => line.includes('overdue-failed')));
});
