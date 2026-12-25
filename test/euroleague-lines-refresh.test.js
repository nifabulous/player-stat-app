'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {runEuroLeagueLinesRefresh} = require('../server/basketball/euroleague-lines-refresh');
const {createMarketCaptureScheduler, credentialsConfigured} = require('../server/market-capture-scheduler');

const NOW = '2026-12-23T08:00:00.000Z';
const TIP = '2026-12-22T19:00:00.000Z';

function scheduleGame(gameCode, home, away, {played = true, homeScore = 80, awayScore = 70} = {}) {
  return {
    gameCode,
    date: TIP,
    played,
    home: {code: home[0], name: home[1], score: homeScore},
    away: {code: away[0], name: away[1], score: awayScore},
  };
}

const realOlympiacos = () => scheduleGame(1, ['MAD', 'Real Madrid'], ['OLY', 'Olympiacos']);
const barcelonaMonaco = () => scheduleGame(2, ['BAR', 'FC Barcelona'], ['MCO', 'AS Monaco']);

function boxscore(gameCode, homePoints = 80, awayPoints = 70) {
  const side = (suffix, points) => ({players: [{
    player: {person: {code: `P${gameCode}${suffix}`, name: `Player ${gameCode}${suffix}`}},
    timePlayed: '30:00',
    points,
  }]});
  return {local: side('H', homePoints), road: side('A', awayPoints)};
}

// Serves the schedule and box scores. A missing box score answers 404.
function fakeApi(schedule, boxscores = {}) {
  const boxscoreRequests = [];
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    if (url.endsWith('/games')) return {ok: true, status: 200, json: async () => schedule};
    const gameCode = Number(/games\/(\d+)\/stats$/.exec(url)[1]);
    boxscoreRequests.push(gameCode);
    if (!boxscores[gameCode]) return {ok: false, status: 404, json: async () => ({})};
    return {ok: true, status: 200, json: async () => boxscores[gameCode]};
  };
  return {fetchImpl, urls, boxscoreRequests};
}

function flashscoreFinal(home, away, homeScore = 80, awayScore = 70) {
  return {
    sport: 'basketball',
    league: 'EuroLeague',
    season: '2026/27',
    provider: 'flashscore-web',
    teams: [{providerTeamId: `fs-${home}`, name: home}, {providerTeamId: `fs-${away}`, name: away}],
    games: [{
      providerGameId: `fs-${home}-${away}`,
      scheduledAt: TIP,
      status: 'final',
      homeProviderTeamId: `fs-${home}`,
      awayProviderTeamId: `fs-${away}`,
      homeScore,
      awayScore,
      playerLines: [],
    }],
  };
}

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;

async function withDb(fn) {
  const db = openDb(':memory:');
  try {
    await fn(db);
  } finally {
    db.close();
  }
}

const refresh = (db, api, env = {}) => runEuroLeagueLinesRefresh({db, env, now: NOW, fetchImpl: api.fetchImpl});

test('adds lines to a final Flashscore scored first, then stops fetching its box score', () => withDb(async db => {
  importBasketballBatch(db, flashscoreFinal('Real Madrid', 'Olympiacos'), {now: '2026-12-22T22:00:00.000Z'});
  const api = fakeApi([realOlympiacos()], {1: boxscore(1)});

  const first = await refresh(db, api);
  assert.equal(first.status, 'succeeded');
  assert.equal(first.playerLinesChanged, 2);
  assert.equal(count(db, 'games'), 1);
  assert.equal(count(db, 'player_game_lines'), 2);
  const importRuns = count(db, 'import_runs');

  const second = await refresh(db, api);
  assert.equal(second.status, 'succeeded');
  assert.equal(second.playerLinesChanged, 0);
  assert.deepEqual(api.boxscoreRequests, [1]);
  assert.equal(count(db, 'import_runs'), importRuns);
}));

test('leaves unplayed games alone and asks for the current season', () => withDb(async db => {
  const api = fakeApi([scheduleGame(1, ['MAD', 'Real Madrid'], ['OLY', 'Olympiacos'], {played: false})]);
  const result = await refresh(db, api, {PSL_BASKETBALL_SEASON: '2026'});
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(api.boxscoreRequests, []);
  assert.match(api.urls[0], /seasons\/E2026\/games$/);
  assert.equal(count(db, 'games'), 0);
}));

test('skips a final whose tipoff is still ahead of the run', () => withDb(async db => {
  const api = fakeApi([{...realOlympiacos(), date: '2026-12-23T08:00:01.000Z'}], {1: boxscore(1)});
  const result = await refresh(db, api);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(api.boxscoreRequests, []);
  assert.equal(count(db, 'games'), 0);
}));

for (const [label, badBoxscore, expected] of [
  ['a box score whose points do not match the score', boxscore(2, 1, 1), /do not reconcile/],
  ['an empty box score', {local: {players: []}, road: {players: []}}, /no player boxscore/],
  ['an unreadable box score', {}, /missing home or away/],
  ['a box score request that fails', null, /failed \(404\)/],
]) {
  test(`saves the other games past ${label}, and retries only the bad one`, () => withDb(async db => {
    const api = fakeApi([realOlympiacos(), barcelonaMonaco()], {1: boxscore(1), 2: badBoxscore});

    const first = await refresh(db, api);
    assert.equal(first.status, 'completed-with-warnings');
    assert.equal(first.playerLinesChanged, 2);
    assert.equal(first.failedGames.length, 1);
    assert.equal(first.failedGames[0].providerGameId, 'euroleague-E2026-2');
    assert.match(first.failedGames[0].error, expected);

    api.boxscoreRequests.length = 0;
    const second = await refresh(db, api);
    assert.deepEqual(api.boxscoreRequests, [2]);
    assert.equal(second.status, 'completed-with-warnings');
    assert.equal(second.failedGames.length, 1);
    assert.equal(count(db, 'player_game_lines'), 2);
  }));
}

test('reports a box score that disagrees with the stored score and adds no lines', () => withDb(async db => {
  importBasketballBatch(db, flashscoreFinal('Real Madrid', 'Olympiacos', 81, 70), {now: '2026-12-22T22:00:00.000Z'});
  const api = fakeApi([realOlympiacos()], {1: boxscore(1)});

  const result = await refresh(db, api);
  assert.equal(result.status, 'completed-with-warnings');
  assert.equal(result.playerLineConflicts.length, 1);
  assert.equal(result.playerLineConflicts[0].reason, 'score-mismatch');
  assert.equal(count(db, 'player_game_lines'), 0);
}));

test('rejects when the schedule request fails', () => withDb(async db => {
  const fetchImpl = async () => ({ok: false, status: 404, json: async () => ({})});
  await assert.rejects(runEuroLeagueLinesRefresh({db, env: {}, now: NOW, fetchImpl}), /failed \(404\)/);
}));

function schedulerHarness({env, cycle, ...rest}) {
  const logs = {info: [], warn: [], error: []};
  const clock = {value: '2026-12-23T00:00:00.000Z'};
  const scheduler = createMarketCaptureScheduler({
    env,
    runCycle: async () => ({status: 'succeeded'}),
    runEuroLeagueLinesCycle: cycle,
    now: () => clock.value,
    setIntervalFn: () => 'timer',
    clearIntervalFn() {},
    logger: {info: line => logs.info.push(line), warn: line => logs.warn.push(line), error: line => logs.error.push(line)},
    ...rest,
  });
  return {scheduler, logs, clock};
}

const cleanRun = {status: 'succeeded', playerLinesChanged: 0, failedGames: [], playerLineConflicts: []};

test('runs the EuroLeague import only when its flag is on', async () => {
  assert.equal(credentialsConfigured({PSL_EUROLEAGUE_LINES_DIRECT: 'true'}), true);
  for (const flag of [undefined, 'false']) {
    let calls = 0;
    const {scheduler} = schedulerHarness({
      env: {PSL_STAKE_API_TOKEN: 'token', PSL_EUROLEAGUE_LINES_DIRECT: flag},
      cycle: async () => { calls += 1; return cleanRun; },
    });
    const result = await scheduler.tick();
    assert.equal(calls, 0);
    assert.equal(Object.hasOwn(result, 'euroLeagueLines'), false);
  }
});

test('runs the EuroLeague import every six hours by default, or at the configured interval', async () => {
  for (const [env, early, due] of [
    [{}, '2026-12-23T05:59:00.000Z', '2026-12-23T06:00:00.000Z'],
    [{PSL_EUROLEAGUE_LINES_INTERVAL_MS: '3600000'}, '2026-12-23T00:59:00.000Z', '2026-12-23T01:00:00.000Z'],
  ]) {
    let calls = 0;
    const {scheduler, clock} = schedulerHarness({
      env: {PSL_EUROLEAGUE_LINES_DIRECT: 'true', ...env},
      cycle: async () => { calls += 1; return cleanRun; },
    });
    const first = await scheduler.tick();
    assert.equal(first.status, 'succeeded');
    assert.equal(first.euroLeagueLines.status, 'succeeded');
    clock.value = early;
    await scheduler.tick();
    assert.equal(calls, 1);
    clock.value = due;
    await scheduler.tick();
    assert.equal(calls, 2);
  }
});

test('logs a failed EuroLeague import, keeps the tick going, and waits for the next interval', async () => {
  let calls = 0;
  let footballCalls = 0;
  const {scheduler, logs} = schedulerHarness({
    env: {PSL_STAKE_API_TOKEN: 'token', PSL_EUROLEAGUE_LINES_DIRECT: 'true'},
    cycle: async () => { calls += 1; throw new Error('EuroLeague outage'); },
    runFootballCycle: async () => { footballCalls += 1; return {status: 'succeeded'}; },
  });
  const result = await scheduler.tick();
  assert.equal(result.status, 'completed-with-warnings');
  assert.equal(footballCalls, 1);
  assert.deepEqual(logs.warn, ['EuroLeague player-line import failed: EuroLeague outage']);
  await scheduler.tick();
  assert.equal(calls, 1);
});

test('logs each skipped game and player line conflict on one line', async () => {
  const {scheduler, logs} = schedulerHarness({
    env: {PSL_EUROLEAGUE_LINES_DIRECT: 'true'},
    cycle: async () => ({
      status: 'completed-with-warnings',
      playerLinesChanged: 24,
      failedGames: [{providerGameId: 'euroleague-E2026-2', error: 'bad\nbox score'}],
      playerLineConflicts: [{providerGameId: 'euroleague-E2026-3', gameId: 'game-3', reason: 'score-mismatch',
        stored: {homeScore: 81, awayScore: 70}, incoming: {homeScore: 80, awayScore: 70}}],
    }),
  });
  await scheduler.tick();
  assert.deepEqual(logs.warn, [
    'EuroLeague player-line import skipped euroleague-E2026-2: bad box score',
    'EuroLeague player lines not added for euroleague-E2026-3 (game game-3): score-mismatch, stored 81 to 70, EuroLeague 80 to 70',
  ]);
  assert.ok(logs.info.includes('EuroLeague player-line import: completed-with-warnings, 24 player lines added'));
});
