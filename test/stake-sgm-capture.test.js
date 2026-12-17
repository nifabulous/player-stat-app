'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const stake = require('../server/import-stake');
const {stakeMatchesFromPayload, normalizeStakeMatches} = require('../server/providers/stake-sportsbook');

const URL_EVENT = 'https://stake.com/sports/basketball/usa/nba/1796947200000-philadelphia-76ers-detroit-pistons/sgm';

function db() {
  const database = openDb(':memory:');
  database.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('phi', 'basketball', 'NBA', 'Philadelphia 76ers', 1),
      ('det', 'basketball', 'NBA', 'Detroit Pistons', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('vj', 'basketball', 'VJ Edgecombe', NULL, '2026-11-20T00:00:00.000Z'),
      ('lebron', 'basketball', 'LeBron James', NULL, '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('phi-det', 'basketball', 'NBA', '2026/27', '2026-12-11T00:00:00.000Z', 'scheduled', 'phi', 'det', 'fixture', '2026-12-10T00:00:00.000Z');
  `);
  return database;
}

const side = (odds, name, disabled = false) => ({disabled, odds, side: name});
const row = (market, line, player, over, under) => ({market, line, player, over, under});

function capture(rows = null) {
  return {
    capturedAt: '2026-12-10T17:42:45.650Z',
    scope: 'Stake NBA SGM player props, default lines only',
    games: [{
      title: 'Philadelphia 76ers VS Detroit Pistons - Stake.com', url: URL_EVENT, count: 6, headline: [],
      rows: rows || [
        row('Assists', '3.5', 'VJ Edgecombe (SG)', side(1.64, 'Over'), side(2.08, 'Under')),
        row('Points + Rebounds', '24.5', 'LeBron James (SF)', side(1.79, 'Over'), side(1.9, 'Under')),
        row('First Quarter Points', '4.5', 'VJ Edgecombe (SG)', side(1.8, 'Over'), side(1.9, 'Under')),
        row('First Quarter Rebounds', '1.5', 'VJ Edgecombe (SG)', side(1.8, 'Over'), side(1.9, 'Under')),
        row('Points', '20.5', 'LeBron James (SF)', side(1.8, 'Over'), side(1.8, 'Under', true)),
        row('Points', '9.5', 'Nobody Known (PG)', side(1.8, 'Over'), side(1.9, 'Under')),
        {market: 'First Scorer', player: 'VJ Edgecombe (SG)', odds: 6.5},
      ],
    }],
  };
}

test('detects a Stake SGM capture and derives teams, start time, and player offers', () => {
  const matches = stakeMatchesFromPayload(capture());
  assert.equal(matches.length, 1);
  const [match] = matches;
  assert.deepEqual(match.competitors.map(item => [item.name, item.role]), [['Philadelphia 76ers', 'home'], ['Detroit Pistons', 'away']]);
  assert.equal(match.startsAt, '2026-12-11T00:00:00.000Z');
  assert.equal(match.sourceUrl, URL_EVENT);
  const assists = match.offers.find(offer => offer.market === 'Assists');
  assert.equal(assists.playerName, 'VJ Edgecombe');
  assert.deepEqual(assists.selections.map(item => [item.side, item.odds, item.line]), [['Over', 1.64, 3.5], ['Under', 2.08, 3.5]]);
});

test('falls back to the scheduled time and fixture when the capture has no URL or title', () => {
  const [match] = stakeMatchesFromPayload({capturedAt: '2026-12-08T21:00:33.977Z', games: [{
    fixture: 'Philadelphia 76ers vs Detroit Pistons', scheduled: '2026-12-11 00:00',
    rows: [row('Assists', '3.5', 'VJ Edgecombe (SG)', side(1.64, 'Over'), side(2.08, 'Under'))],
  }]});
  assert.deepEqual(match.competitors.map(item => item.name), ['Philadelphia 76ers', 'Detroit Pistons']);
  assert.equal(match.startsAt, '2026-12-11T00:00:00.000Z');
});

test('treats timezone-less second-precision schedules as UTC', () => {
  const modulePath = path.resolve(__dirname, '../server/providers/stake-sportsbook.js');
  const script = `
    const {stakeMatchesFromPayload} = require(${JSON.stringify(modulePath)});
    const [match] = stakeMatchesFromPayload({games: [{
      fixture: 'Philadelphia 76ers vs Detroit Pistons', scheduled: '2026-12-11 00:00:00', rows: [],
    }]});
    process.stdout.write(JSON.stringify(match?.startsAt || null));
  `;
  const result = childProcess.spawnSync(process.execPath, ['-e', script], {
    env: {...process.env, TZ: 'America/Los_Angeles'}, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), '2026-12-11T00:00:00.000Z');
});

test('normalizes complete player pairs and reports what it dropped instead of hiding it', () => {
  const database = db();
  const result = normalizeStakeMatches(stakeMatchesFromPayload(capture()), {db: database, season: '2026/27', capturedAt: '2026-12-10T17:42:45.650Z'});
  const keyed = Object.fromEntries(result.rows.map(item => [`${item.playerId}:${item.market}`, item]));
  assert.deepEqual(Object.keys(keyed).sort(), ['lebron:pointsRebounds', 'vj:assists', 'vj:firstQuarterPoints']);
  assert.equal(keyed['vj:assists'].gameId, 'phi-det');
  assert.equal(keyed['vj:assists'].line, 3.5);
  assert.equal(keyed['vj:assists'].overOdds, 1.64);
  assert.equal(keyed['vj:assists'].underOdds, 2.08);
  // First Quarter Rebounds must never be stored as full-game rebounds.
  assert.equal(result.rows.some(item => item.market === 'rebounds'), false);
  assert.deepEqual(result.unresolvedPlayers, ['Nobody Known']);
  // half-disabled pair, First Quarter Rebounds, and First Scorer
  assert.equal(result.skippedRows, 3);
  database.close();
});

test('a player name that is blank after trimming is skipped, never stored as a game total', () => {
  const database = db();
  const rows = [
    row('Points', '20.5', '  ', side(1.8, 'Over'), side(1.9, 'Under')),
    row('Points', '20.5', ' (SG)', side(1.8, 'Over'), side(1.9, 'Under')),
    row('Assists', '3.5', 'VJ Edgecombe (SG)', side(1.64, 'Over'), side(2.08, 'Under')),
  ];
  const result = normalizeStakeMatches(stakeMatchesFromPayload(capture(rows)), {db: database, season: '2026/27', capturedAt: '2026-12-10T17:42:45.650Z'});
  assert.deepEqual(result.rows.map(item => `${item.playerId}:${item.market}`), ['vj:assists']);
  assert.equal(result.rows.some(item => item.selection === 'match'), false);
  assert.equal(result.skippedRows, 2);
  database.close();
});

test('imports Stake games[].players exports with Sports Betting title format natively', () => {
  const database = db();
  const payload = {
    capturedAt: '2026-12-10T17:42:45.650Z',
    games: [{
      title: 'Basketball - NBA: Philadelphia 76ers - Detroit Pistons | Sports Betting',
      url: URL_EVENT,
      capturedAt: '2026-12-10T17:40:00.000Z',
      players: [{
        player: 'VJ Edgecombe',
        team: 'Philadelphia 76ers',
        markets: [{
          market: 'Assists',
          line: 3.5,
          sides: [{side: 'Over', odds: 1.64, disabled: false}, {side: 'Under', odds: 2.08, disabled: false}],
        }],
      }],
    }],
  };
  const matches = stakeMatchesFromPayload(payload);
  assert.equal(matches.length, 1);
  const result = normalizeStakeMatches(matches, {db: database, season: '2026/27', capturedAt: payload.capturedAt});
  assert.equal(result.matched, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].playerId, 'vj');
  assert.equal(result.rows[0].market, 'assists');
  assert.equal(result.rows[0].line, 3.5);

  const undated = {...payload, games: [{...payload.games[0], url: 'https://stake.com/sports/basketball/usa/nba/philadelphia-76ers-detroit-pistons/sgm'}]};
  assert.equal(stakeMatchesFromPayload(undated).length, 0);
  database.close();
});

test('imports the flattened Stake SGM export shape with players[].props', () => {
  const [match] = stakeMatchesFromPayload({
    capturedAt: '2026-12-17T21:39:22.715Z',
    games: [{
      title: 'Basketball - NBA: Philadelphia 76ers - Dallas Mavericks | Sports Betting',
      url: 'https://stake.com/sports/basketball/usa/nba/1797552000000-philadelphia-76ers-dallas-mavericks/sgm',
      scheduled: '2026-12-18T00:00:00.000Z',
      players: [{player: 'VJ Edgecombe', props: [{
        market: 'Points', line: 20.5, last5: [18, 21, 16, 24, 19],
        over: {odds: 1.8, suspended: false}, under: {odds: 2, suspended: false},
      }]}],
    }],
  });
  assert.equal(match.startsAt, '2026-12-18T00:00:00.000Z');
  assert.deepEqual(match.offers, [{market: 'Points', playerName: 'VJ Edgecombe', line: 20.5, selections: [
    {side: 'Over', odds: 1.8, line: 20.5}, {side: 'Under', odds: 2, line: 20.5},
  ]}]);
});

test('import-stake --file stores SGM props at the capture time and a repeat import adds nothing', async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stake-sgm-'));
  const file = path.join(dir, 'capture.json');
  fs.writeFileSync(file, JSON.stringify(capture()));
  const args = {season: '2026/27', file};
  const first = await stake.run({db: database, env: {}, args, now: '2026-12-10T22:00:00.000Z'});
  assert.equal(first.capturedAt, '2026-12-10T17:42:45.650Z');
  assert.equal(first.rows, 3);
  assert.deepEqual(first.unresolvedPlayers, ['Nobody Known']);
  const stored = database.prepare("SELECT scope, captured_at AS capturedAt, provider FROM market_lines WHERE player_id IS NOT NULL").all();
  assert.equal(stored.length, 3);
  assert.deepEqual([...new Set(stored.map(item => item.scope))], ['player']);
  assert.deepEqual([...new Set(stored.map(item => item.capturedAt))], ['2026-12-10T17:42:45.650Z']);
  await stake.run({db: database, env: {}, args, now: '2026-12-10T23:00:00.000Z'});
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM market_lines').get().n, 3);
  fs.rmSync(dir, {recursive: true, force: true});
  database.close();
});

test('an explicit --captured-at overrides the capture file time, and a dry run writes nothing', async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stake-sgm-'));
  const file = path.join(dir, 'capture.json');
  fs.writeFileSync(file, JSON.stringify(capture()));
  const dry = await stake.run({db: database, env: {}, args: {season: '2026/27', file, dryRun: true, capturedAt: '2026-12-10T18:00:00.000Z'}, now: '2026-12-10T22:00:00.000Z'});
  assert.equal(dry.status, 'dry-run');
  assert.equal(dry.capturedAt, '2026-12-10T18:00:00.000Z');
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM market_lines').get().n, 0);
  fs.rmSync(dir, {recursive: true, force: true});
  database.close();
});

test('legacy capture files keep using the run time even if they carry a capturedAt field', async () => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stake-sgm-'));
  const file = path.join(dir, 'capture.json');
  fs.writeFileSync(file, JSON.stringify({capturedAt: '2020-01-01T00:00:00.000Z', matches: [{
    startsAt: '2026-12-11T00:00:00.000Z', competitors: [{name: 'Philadelphia 76ers', role: 'home'}, {name: 'Detroit Pistons', role: 'away'}],
    offers: [{name: 'Match Winner', selections: [{name: 'Philadelphia 76ers', decimalOdds: 1.44}, {name: 'Detroit Pistons', decimalOdds: 2.53}]}],
  }]}));
  const result = await stake.run({db: database, env: {}, args: {season: '2026/27', file}, now: '2026-12-10T22:00:00.000Z'});
  assert.equal(result.capturedAt, '2026-12-10T22:00:00.000Z');
  fs.rmSync(dir, {recursive: true, force: true});
  database.close();
});

test('single-fixture player boards retain source, timestamp and only exact game roster matches', async t => {
  const database = db();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stake-board-'));
  t.after(() => { database.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const file = path.join(dir, 'capture.json');
  database.exec(`INSERT INTO player_game_lines(game_id,player_id,team_id,provider,counts_json,updated_at)
    VALUES ('phi-det','vj','phi','fixture','{}','2026-12-11T04:00:00Z')`);
  const board = {capturedAt: '2026-12-10T17:00:00Z', fixture: 'Philadelphia 76ers vs Detroit Pistons',
    scheduled: '2026-12-11T01:00:00+01:00', sourceUrl: URL_EVENT, rows: capture().games[0].rows};
  fs.writeFileSync(file, JSON.stringify(board));
  const args = {season: '2026/27', file};
  const first = await stake.run({db: database, env: {}, args});
  assert.equal(first.rows, 2);
  assert.deepEqual(first.unresolvedPlayers, ['LeBron James','Nobody Known']);
  await stake.run({db: database, env: {}, args});
  const stored = database.prepare('SELECT player_id, source_url, captured_at FROM market_lines').all();
  assert.equal(stored.length, 2);
  assert.ok(stored.every(r => r.player_id === 'vj' && r.source_url === URL_EVENT && r.captured_at === '2026-12-10T17:00:00.000Z'));
  await assert.rejects(stake.run({db: database, env: {}, args: {...args, capturedAt: '2026-12-11T00:00:00Z'}}), /precede tipoff/);
});

test('single-fixture boards reject a selection-level player outside the exact offer roster', () => {
  const database = db();
  database.exec(`INSERT INTO player_game_lines(game_id,player_id,team_id,provider,counts_json,updated_at)
    VALUES ('phi-det','vj','phi','fixture','{}','2026-12-11T04:00:00Z')`);
  const match = {
    singleBoard: true,
    startsAt: '2026-12-11T00:00:00.000Z',
    sourceUrl: URL_EVENT,
    competitors: [{name: 'Philadelphia 76ers', role: 'home'}, {name: 'Detroit Pistons', role: 'away'}],
    offers: [{market: 'Points', playerName: 'VJ Edgecombe', line: 10.5, selections: [
      {name: 'Over', playerName: 'LeBron James', odds: 1.8, line: 10.5},
      {name: 'Under', playerName: 'LeBron James', odds: 1.9, line: 10.5},
    ]}],
  };
  const result = normalizeStakeMatches([match], {db: database, season: '2026/27', capturedAt: '2026-12-10T17:00:00.000Z'});
  assert.equal(result.rows.length, 0);
  assert.deepEqual(result.unresolvedPlayers, ['LeBron James']);
  assert.equal(result.skippedRows, 2);
  database.close();
});
