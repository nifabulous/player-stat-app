'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {createMarketCaptureScheduler} = require('../server/market-capture-scheduler');
const common = require('../server/providers/sportybet-common');
const football = require('../server/providers/sportybet-football');
const {planAsks} = require('../server/sportybet-ask-plan');
const {runSportyBetBasketballCaptureCycle} = require('../server/sportybet-basketball-capture');

const NOW = '2026-12-05T10:00:00.000Z';
const MINUTE = 60_000;
const ENV = {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true'};
const LIMITED = {bizCode: 19411, message: 'Rate limit exceeded. Please try again later.'};
const after = minutes => new Date(Date.parse(NOW) + minutes * MINUTE).toISOString();

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => body};
}

function clock(t) {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(NOW)});
  return minutes => t.mock.timers.setTime(Date.parse(NOW) + minutes * MINUTE);
}

// Asks for one event and says whether a request really went out.
async function ask(db, body, {provider = common, status = 200} = {}) {
  let sent = 0;
  let error = null;
  try {
    await provider.fetchSportyBetEventMarkets({db, eventId: 'sr:match:1', fetchImpl: async () => { sent += 1; return response(body, status); }});
  } catch (caught) { error = caught; }
  return {sent, error};
}
const OK = {bizCode: 10000, data: {}};

test('a rate limit pauses basketball and football requests for 15 minutes', async t => {
  const db = openDb(':memory:');
  const at = clock(t);
  const limited = await ask(db, LIMITED);
  assert.equal(limited.error.rateLimited, true);
  assert.match(limited.error.message, /event sr:match:1 returned bizCode 19411 \(Rate limit exceeded\. Please try again later\.\)/);
  at(14);
  const paused = await ask(db, OK);
  assert.equal(paused.sent, 0);
  assert.equal(paused.error.message, 'SportyBet requests are paused until 2026-12-05T10:15:00.000Z after a rate limit');
  assert.equal((await ask(db, OK, {provider: football})).sent, 0);
  at(15);
  assert.deepEqual(await ask(db, OK, {provider: football}), {sent: 1, error: null});
  db.close();
});

test('a rate limit seen by football pauses basketball too', async t => {
  const db = openDb(':memory:');
  clock(t);
  assert.equal((await ask(db, LIMITED, {provider: football})).error.rateLimited, true);
  assert.equal((await ask(db, OK)).sent, 0);
  db.close();
});

test('HTTP 429 counts as a rate limit for both sports', async t => {
  clock(t);
  for (const provider of [common, football]) {
    const db = openDb(':memory:');
    assert.equal((await ask(db, {}, {provider, status: 429})).error.rateLimited, true);
    assert.equal((await ask(db, OK, {provider})).sent, 0);
    db.close();
  }
});

test('the pause doubles up to an hour while the limit lasts, and an answer resets it', async t => {
  const db = openDb(':memory:');
  const at = clock(t);
  const sent = [];
  for (let minute = 0; minute <= 180; minute += 5) {
    at(minute);
    if ((await ask(db, LIMITED)).sent) sent.push(minute);
  }
  assert.deepEqual(sent, [0, 15, 45, 105, 165]);
  at(225);
  assert.equal((await ask(db, OK)).sent, 1);
  assert.equal((await ask(db, LIMITED)).sent, 1);
  at(240);
  assert.equal((await ask(db, OK)).sent, 1, 'back to 15 minutes');
  db.close();
});

test('an unreadable or far future pause is ignored', async t => {
  const db = openDb(':memory:');
  clock(t);
  for (const body of ['not json', '{}', JSON.stringify({until: after(600), pauseMs: 15 * MINUTE})]) {
    db.prepare('INSERT OR REPLACE INTO api_cache (url, fetched_at, body) VALUES (?, ?, ?)').run('sportybet-rate-limit', NOW, body);
    assert.equal((await ask(db, OK)).sent, 1, body);
  }
  db.close();
});

function seed(db, minutes) {
  return minutes.map((minute, n) => {
    for (const side of ['h', 'a']) {
      db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'EuroLeague', ?, 1)")
        .run(`${side}${n}`, `${side === 'h' ? 'Homeclub' : 'Awayclub'}${n}`);
    }
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES (?, 'basketball', 'EuroLeague', '2026/27', ?, 'scheduled', ?, ?, 'fixture', ?)`).run(`g${n}`, after(minute), `h${n}`, `a${n}`, NOW);
    return {eventId: `sr:match:${n}`, estimateStartTime: Date.parse(after(minute)), tournamentName: 'Euroleague',
      homeTeamId: `sr:competitor:h${n}`, awayTeamId: `sr:competitor:a${n}`, homeTeamName: `Homeclub${n}`, awayTeamName: `Awayclub${n}`, markets: []};
  });
}

function feed(events, onEvent = () => null) {
  const asked = [];
  const fetchImpl = async url => {
    const {pathname, searchParams} = new URL(url);
    if (pathname.endsWith('/pcUpcomingEvents')) {
      asked.push('list');
      return response({bizCode: 10000, data: {totalNum: events.length, tournaments: [{id: 'sr:tournament:138', name: 'Euroleague', events}]}});
    }
    const id = searchParams.get('eventId');
    asked.push(id);
    return onEvent(id) || response({bizCode: 10000, data: {...events.find(event => event.eventId === id),
      markets: [{id: '18', name: 'Over/Under (incl. overtime)', specifier: 'total=165.5', outcomes: [
        {id: '12', desc: 'Over 165.5', odds: '1.90'}, {id: '13', desc: 'Under 165.5', odds: '1.90'}]}]}});
  };
  return {fetchImpl, asked};
}

test('a rate limit ends the capture at once and the next runs send nothing', async t => {
  const db = openDb(':memory:');
  const at = clock(t);
  const {fetchImpl, asked} = feed(seed(db, [60, 60, 60, 24 * 60]), id => (id === 'sr:match:1' ? response(LIMITED) : null));
  const first = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl});
  assert.deepEqual(asked, ['list', 'sr:match:0', 'sr:match:1']);
  assert.equal(first.status, 'completed-with-warnings');
  assert.deepEqual([first.captures.length, first.failures.length, first.notTried, first.skippedWindows], [1, 1, 1, ['t24']]);
  assert.equal(first.pausedUntil, after(15));
  at(5);
  const second = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: after(5), fetchImpl});
  assert.equal(asked.length, 3);
  assert.deepEqual([second.status, second.pausedUntil, second.failures], ['paused', after(15), []]);
  db.close();
});

test('a rate limited games list reports the pause, with or without a due window', async t => {
  clock(t);
  for (const [minutes, skipped] of [[[600], []], [[60, 24 * 60], ['t24']]]) {
    const db = openDb(':memory:');
    seed(db, minutes);
    let sent = 0;
    const result = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, askedAt: new Map(),
      fetchImpl: async () => { sent += 1; return response(LIMITED); }});
    assert.equal(sent, 1);
    assert.deepEqual([result.status, result.pausedUntil, result.failures.length, result.skippedWindows], ['failed', after(15), 1, skipped]);
    db.close();
  }
});

test('distant games are asked for every 30 minutes and near games on every run', async t => {
  const db = openDb(':memory:');
  const at = clock(t);
  const {fetchImpl, asked} = feed(seed(db, [600, 115]));
  const askedAt = new Map();
  const counts = {'sr:match:0': [], 'sr:match:1': []};
  for (let minute = 0; minute <= 30; minute += 5) {
    at(minute);
    asked.length = 0;
    await runSportyBetBasketballCaptureCycle({db, env: ENV, now: after(minute), fetchImpl, askedAt});
    for (const id of asked) counts[id]?.push(minute);
  }
  assert.deepEqual(counts, {'sr:match:0': [0, 30], 'sr:match:1': [0, 5, 10, 15, 20, 25, 30]});
  db.close();
});

test('a game in a capture window is asked for even if it was asked for minutes ago', async t => {
  const db = openDb(':memory:');
  clock(t);
  const {fetchImpl, asked} = feed(seed(db, [24 * 60, 600]));
  const askedAt = new Map([['sr:match:0', Date.parse(NOW) - 5 * MINUTE]]);
  await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl, askedAt});
  assert.deepEqual(asked, ['list', 'sr:match:0']);
  assert.equal(askedAt.get('sr:match:0'), Date.parse(NOW), 'a window capture counts as asking');
  db.close();
});

test('a distant game held back by due windows is asked for on the next free run', async t => {
  const db = openDb(':memory:');
  const at = clock(t);
  const {fetchImpl, asked} = feed(seed(db, [600, 24 * 60 + 10]));
  const askedAt = new Map([['sr:match:0', Date.parse(NOW) - 25 * MINUTE]]);
  const perRun = [];
  for (const minute of [0, 5, 10, 15, 20, 25]) {
    at(minute);
    asked.length = 0;
    await runSportyBetBasketballCaptureCycle({db, env: ENV, now: after(minute), fetchImpl, askedAt});
    perRun.push(asked.filter(id => id !== 'list').join());
  }
  assert.deepEqual(perRun, [...Array(5).fill('sr:match:1'), 'sr:match:0']);
  db.close();
});

test('one run asks for 15 games at most, and every game gets its turn', () => {
  const nowMs = Date.parse(NOW);
  const targets = Array.from({length: 100}, (_, n) => ({eventId: `e${n}`, game: {scheduledAt: after(600)}}));
  const near = {eventId: 'near', game: {scheduledAt: after(90)}};
  const askedAt = new Map([['near', nowMs], ['old', nowMs - 25 * 60 * MINUTE]]);
  const seen = new Set();
  for (let run = 0; run < 8; run += 1) {
    const at = nowMs + run * 5 * MINUTE;
    const plan = planAsks([...targets, near], {askedAt, nowMs: at});
    assert.equal(plan.length, 15);
    assert.equal(plan[0].eventId, 'near');
    for (const {eventId} of plan) { seen.add(eventId); askedAt.set(eventId, at); }
  }
  assert.equal(seen.size, 101);
  assert.equal(askedAt.has('old'), false);
});

test('the scheduler logs a pause once and paces games across runs', async () => {
  const warnings = [];
  const maps = [];
  const until = [after(15), after(15), after(45)];
  const scheduler = createMarketCaptureScheduler({
    db: {}, env: ENV, runCycle: async () => ({status: 'succeeded'}),
    runSportyBetBasketballCycle: async ({askedAt}) => { maps.push(askedAt); return {status: 'paused', pausedUntil: until[maps.length - 1], captures: []}; },
    runSportyBetRefresh: () => { throw new Error('must not refresh while paused'); },
    logger: {info() {}, error() {}, warn: text => warnings.push(text)},
  });
  const result = await scheduler.tick();
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(result.status, 'completed-with-warnings');
  assert.ok(maps[0] instanceof Map && maps[0] === maps[2]);
  assert.deepEqual(warnings, [after(15), after(45)].map(time => `SportyBet rate limit reached: requests for all sports are paused until ${time}`));
});
