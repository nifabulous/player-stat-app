'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const stake = require('../server/import-stake');
const stakeProvider = require('../server/providers/stake-sportsbook');
const odds = require('../server/import-odds-api');
const {importSourceSeason} = require('../server/football-linking');
const footballStake = require('../server/providers/stake-football');

test('Stake importer validates bounded CLI options without requiring a key', () => {
  assert.deepEqual(stake.parseArgs(['--season', '2026', '--date', '2026-11-28', '--capture-window', 't1', '--captured-at', '2026-11-27T00:00:00.000Z', '--dry-run']), {
    season: '2026', date: '2026-11-28', language: 'en', captureWindow: 't1', capturedAt: '2026-11-27T00:00:00.000Z', dryRun: true,
  });
  assert.throws(() => stake.parseArgs(['--date', 'tomorrow']), /YYYY-MM-DD/);
  assert.throws(() => stake.parseArgs(['--language', 'english']), /two-letter/);
  assert.throws(() => stake.parseArgs(['--capture-window', 't2']), /capture window/);
  assert.deepEqual(stake.parseArgs(['--sport', 'football', '--tournament', 'Premier League', '--season', '2026/27']), {
    season: '2026/27', date: null, language: 'en', sport: 'football', tournament: 'Premier League', dryRun: false,
  });
  assert.deepEqual(stake.parseArgs(['--sport', 'football', '--provider', 'sportybet', '--bookmaker', 'sportybet']), {
    season: '2026/27', date: null, language: 'en', sport: 'football', provider: 'sportybet', bookmaker: 'sportybet', dryRun: false,
  });
});

test('Stake importer stores normalized lines while keeping secrets out of its summary', async () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('import-home', 'basketball', 'NBA', 'Import Home', 1),
      ('import-away', 'basketball', 'NBA', 'Import Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('import-player', 'basketball', 'Import Player', '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('import-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'import-home', 'import-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
  const body = [
    {id: 'basketball', name: 'Basketball'},
  ];
  const responses = [
    {data: [{id: 'basketball', name: 'Basketball'}]},
    {data: [{id: 'nba', name: 'NBA'}]},
    {data: [{startsAt: '2026-11-28T01:00:00.000Z', competitors: [
      {name: 'Import Home', role: 'home'}, {name: 'Import Away', role: 'away'},
    ], offers: [{name: 'Match Winner', selections: [{name: 'Import Home', decimalOdds: 1.8, available: true}, {name: 'Import Away', decimalOdds: 2.1, available: true}]}]}, {startsAt: '2026-11-28T01:00:00.000Z', competitors: [
      {name: 'Import Home', role: 'home'}, {name: 'Import Away', role: 'away'},
    ], offers: [{name: 'Player Points', playerName: 'Import Player', line: 20.5, selections: [{name: 'Over', decimalOdds: 1.8}, {name: 'Under', decimalOdds: 2.1}]}]}]},
  ];
  const result = await stake.run({db, env: {PSL_STAKE_API_KEY: 'secret', PSL_STAKE_API_BASE_URL: 'https://stake.test'}, args: {season: '2026/27', captureWindow: 't1'}, now: '2026-11-27T20:00:00.000Z', fetchImpl: async () => ({
    ok: true, status: 200, headers: new Headers({'x-ratelimit-remaining': '1'}), json: async () => responses.shift() || body,
  })});
  assert.equal(result.rows, 3);
  assert.equal(result.playerRows, 1);
  assert.equal(result.rateLimitRemaining, 1);
  assert.equal(result.captureWindow, 't1');
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'apiKey'), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM market_lines').get().n, 3);
  db.close();
});

test('Odds API parser keeps the free importer h2h-only and validates season labels', () => {
  assert.deepEqual(odds.parseArgs(['--season', '2026', '--dry-run']), {season: '2026', dryRun: true});
  assert.throws(() => odds.parseArgs(['--season', '2026-27']), /season/);
});

test('Stake normalizer imports saved core, team, and player markets', () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('market-home', 'basketball', 'NBA', 'Market Home', 1),
      ('market-away', 'basketball', 'NBA', 'Market Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('market-player', 'basketball', 'Market Player', NULL, '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('market-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'market-home', 'market-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
  const normalized = stakeProvider.normalizeStakeMatches([{
    id: 'saved-match', startsAt: '2026-11-28T01:00:00.000Z', sourceUrl: 'https://stake.test/event/saved',
    competitors: [{name: 'Market Home', role: 'home'}, {name: 'Market Away', role: 'away'}],
    offers: [
      {name: 'Match Winner', selections: [
        {name: 'Market Home', decimalOdds: 1.8}, {name: 'Market Away', decimalOdds: 2.1},
      ]},
      {name: 'Total (Incl. Overtime)', line: 215.5, selections: [
        {name: 'Over', decimalOdds: 1.9}, {name: 'Under', decimalOdds: 1.9},
      ]},
      {name: 'Market Home Total (Incl. Overtime)', line: 110.5, selections: [
        {name: 'Over', decimalOdds: 1.85}, {name: 'Under', decimalOdds: 1.95},
      ]},
      {name: 'Player Points', playerName: 'Market Player', line: 20.5, selections: [
        {name: 'Over', decimalOdds: 1.91}, {name: 'Under', decimalOdds: 1.77},
      ]},
    ],
  }], {db, season: '2026/27', capturedAt: '2026-11-27T20:00:00.000Z'});
  assert.equal(normalized.matched, 1);
  assert.equal(normalized.rows.length, 5);
  assert.deepEqual(normalized.rows.map(row => row.market).sort(), ['moneyline', 'moneyline', 'points', 'points', 'points']);
  assert.ok(normalized.rows.some(row => row.playerId === 'market-player' && row.overOdds === 1.91 && row.underOdds === 1.77));
  assert.ok(normalized.rows.some(row => row.teamId === 'market-home' && row.overOdds === 1.85));
  assert.ok(normalized.rows.some(row => row.selection === 'match' && row.line === 215.5));
  db.close();
});

test('normalizes Stake football 1x2, total-goals, and handicap markets for canonical fixtures', () => {
  const db = openDb(':memory:');
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [{
      sourceMatchId: 'fixture-1', date: '2026-12-05', kickoffTime: '2026-12-05T12:30:00.000Z', status: 'scheduled',
      home: {sourceTeamId: 'home', name: 'Alpha FC'}, away: {sourceTeamId: 'away', name: 'Beta FC'}, lines: [],
    }],
  }, {now: '2026-12-04T18:00:00.000Z'});
  const rows = footballStake.normalizeStakeFootballMatches([{
    id: 'stake-football-1', startsAt: '2026-12-05T12:30:00.000Z',
    competitors: [{name: 'Alpha FC', role: 'home'}, {name: 'Beta FC', role: 'away'}],
    offers: [
      {name: 'Match Winner', selections: [
        {name: 'Alpha FC', decimalOdds: 1.8}, {name: 'Draw', decimalOdds: 3.6}, {name: 'Beta FC', decimalOdds: 4.7},
      ]},
      {name: 'Total Goals', line: 2.5, selections: [{name: 'Over', decimalOdds: 1.9}, {name: 'Under', decimalOdds: 1.85}]},
      {name: 'Asian Handicap', line: -0.5, selections: [{name: 'Alpha FC', decimalOdds: 1.95}, {name: 'Beta FC', decimalOdds: 1.9}]},
    ],
  }], {db, competition: 'Premier League', season: '2026/27', capturedAt: '2026-12-04T18:00:00.000Z'});
  assert.equal(rows.matched, 1);
  assert.equal(rows.skipped, 0);
  assert.deepEqual(rows.odds.map(row => row.market).sort(), ['1x2', 'ah', 'ou25']);
  assert.deepEqual(rows.odds.find(row => row.market === '1x2'), {
    matchId: rows.odds[0].matchId, source: 'stake-sportsbook', bookmaker: 'stake', market: '1x2', line: null,
    priceHome: 1.8, priceDraw: 3.6, priceAway: 4.7, priceOver: null, priceUnder: null,
  });
  assert.equal(rows.odds.find(row => row.market === 'ou25').priceOver, 1.9);
  assert.equal(rows.odds.find(row => row.market === 'ah').line, -0.5);
  db.close();
});

test('imports a saved Stake football capture into the football odds table', async () => {
  const db = openDb(':memory:');
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27', matches: [{
      sourceMatchId: 'fixture-2', date: '2026-12-05', kickoffTime: '2026-12-05T15:00:00.000Z', status: 'scheduled',
      home: {sourceTeamId: 'home-2', name: 'Gamma FC'}, away: {sourceTeamId: 'away-2', name: 'Delta FC'}, lines: [],
    }],
  }, {now: '2026-12-04T18:00:00.000Z'});
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'stake-football-')), 'capture.json');
  require('node:fs').writeFileSync(file, JSON.stringify({matches: [{
    startsAt: '2026-12-05T15:00:00.000Z', competitors: [{name: 'Gamma FC', role: 'home'}, {name: 'Delta FC', role: 'away'}],
    offers: [{name: 'Match Winner', selections: [{name: 'Gamma FC', decimalOdds: 1.7}, {name: 'Draw', decimalOdds: 3.8}, {name: 'Delta FC', decimalOdds: 5.1}]}],
  }]}));
  const result = await stake.run({db, env: {}, args: {sport: 'football', tournament: 'Premier League', season: '2026/27', file, captureWindow: 't1'}, now: '2026-12-04T18:00:00.000Z'});
  assert.equal(result.sport, 'football');
  assert.equal(result.rows, 1);
  assert.equal(result.written, 1);
  assert.equal(db.prepare('SELECT price_home AS home, price_draw AS draw, price_away AS away, snapshot, captured_at AS capturedAt FROM football_match_odds').get().home, 1.7);
  assert.equal(db.prepare('SELECT snapshot FROM football_match_odds').get().snapshot, 'pre_close');
  require('node:fs').rmSync(require('node:path').dirname(file), {recursive: true, force: true});
  db.close();
});

test('Stake importer accepts a saved JSON capture through --file', async () => {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('file-home', 'basketball', 'NBA', 'File Home', 1),
      ('file-away', 'basketball', 'NBA', 'File Away', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('file-game', 'basketball', 'NBA', '2026/27', '2026-11-28T01:00:00.000Z', 'scheduled', 'file-home', 'file-away', 'fixture', '2026-11-27T00:00:00.000Z');
  `);
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stake-capture-')), 'capture.json');
  fs.writeFileSync(file, JSON.stringify({matches: [{startsAt: '2026-11-28T01:00:00.000Z', competitors: [
    {name: 'File Home', role: 'home'}, {name: 'File Away', role: 'away'},
  ], offers: [{name: 'Match Winner', selections: [
    {name: 'File Home', decimalOdds: 1.8}, {name: 'File Away', decimalOdds: 2.1},
  ]}]}]}));
  const result = await stake.run({db, env: {}, args: {season: '2026/27', file, dryRun: false}, now: '2026-11-27T20:00:00.000Z'});
  assert.equal(result.rows, 2);
  assert.equal(result.requests, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM market_lines').get().n, 2);
  fs.rmSync(path.dirname(file), {recursive: true, force: true});
  db.close();
});

test('Stake market cache persists rate-limit cooldowns without storing credentials', () => {
  const db = openDb(':memory:');
  const cache = stake.marketCache(db);
  cache.setCooldown('stake-sportsbook', {until: '2026-11-27T21:00:00.000Z', retryAfter: '3600'});
  const cooldown = cache.getCooldown('stake-sportsbook', '2026-11-27T20:01:00.000Z');
  assert.deepEqual(cooldown, {
    until: '2026-11-27T21:00:00.000Z', retryAfter: '3600',
  });
  assert.equal(cooldown.token, undefined);
  assert.equal(cooldown.apiKey, undefined);
  db.close();
});

test('pregame import filters normalized market rows to the selected games', () => {
  const normalized = {rows: [{gameId: 'wanted', market: 'points'}, {gameId: 'other', market: 'points'}], matched: 2, skipped: 0};
  const filtered = stake.filterGameRows(normalized, ['wanted']);
  assert.deepEqual(filtered.rows.map(row => row.gameId), ['wanted']);
  assert.equal(filtered.matched, 1);
  assert.deepEqual(odds.filterGameRows(normalized, ['wanted']).rows.map(row => row.gameId), ['wanted']);
});
