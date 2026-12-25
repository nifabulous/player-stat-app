'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {listMarketLines} = require('../server/market-lines');
const {createMarketCaptureScheduler} = require('../server/market-capture-scheduler');
const {runSportyBetBasketballCapture, runSportyBetBasketballCaptureCycle} = require('../server/sportybet-basketball-capture');

const NOW = '2026-12-05T10:00:00.000Z';
const ENV = {PSL_SPORTYBET_BASKETBALL_DIRECT: 'true', PSL_SPORTYBET_BASE_URL: 'https://www.sportybet.com/api/ng'};
const REFUSED = {bizCode: 19411, message: 'Event is not available'};

function response(body, status = 200) {
  return {ok: status >= 200 && status < 300, status, json: async () => body};
}

const eventId = n => `sr:match:${n}`;

function seed(db, tipoffs) {
  return tipoffs.map((tipoff, index) => {
    const n = index + 1;
    db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'EuroLeague', ?, 1)").run(`h${n}`, `Homeclub${n}`);
    db.prepare("INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, 'basketball', 'EuroLeague', ?, 1)").run(`a${n}`, `Awayclub${n}`);
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES (?, 'basketball', 'EuroLeague', '2026/27', ?, 'scheduled', ?, ?, 'fixture', ?)`).run(`g${n}`, tipoff, `h${n}`, `a${n}`, NOW);
    return {
      eventId: eventId(n), estimateStartTime: Date.parse(tipoff), tournamentName: 'Euroleague',
      homeTeamId: `sr:competitor:h${n}`, awayTeamId: `sr:competitor:a${n}`,
      homeTeamName: `Homeclub${n}`, awayTeamName: `Awayclub${n}`, markets: [],
    };
  });
}

// `onEvent(id, attempt)` returns a response or throws; null means the normal priced answer.
function feed(events, {onList = () => null, onEvent = () => null} = {}) {
  const calls = {list: 0, events: []};
  const fetchImpl = async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pcUpcomingEvents')) {
      calls.list += 1;
      return onList(calls.list) || response({bizCode: 10000, data: {totalNum: events.length,
        tournaments: [{id: 'sr:tournament:138', name: 'Euroleague', events}]}});
    }
    const id = parsed.searchParams.get('eventId');
    calls.events.push(id);
    return onEvent(id, calls.events.filter(item => item === id).length) || response({bizCode: 10000, data: {
      ...events.find(event => event.eventId === id),
      markets: [{id: '18', name: 'Over/Under (incl. overtime)', specifier: 'total=165.5', outcomes: [
        {id: '12', desc: 'Over 165.5', odds: '1.90'}, {id: '13', desc: 'Under 165.5', odds: '1.90'}]}],
    }});
  };
  return {fetchImpl, calls};
}

const hours = (...values) => values.map(value => new Date(Date.parse(NOW) + value * 3_600_000).toISOString());
const priced = (db, gameId) => listMarketLines(db, {gameId, provider: 'sportybet', limit: null}).length;
const capture = (db, fetchImpl, options = {}) => runSportyBetBasketballCapture({db, env: ENV, fetchImpl,
  options: {competition: 'EuroLeague', season: '2026/27', now: NOW, captureWindow: 't1', ...options}});

test('one refused game does not stop prices for the others', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1, 1, 1)), {onEvent: id => (id === eventId(2) ? response(REFUSED) : null)});
  const result = await capture(db, fetchImpl);
  assert.deepEqual(['g1', 'g2', 'g3'].map(id => priced(db, id)), [1, 0, 1]);
  assert.equal(result.status, 'completed-with-warnings');
  assert.deepEqual(result.captures.map(item => item.gameId), ['g1', 'g3']);
  assert.deepEqual(result.failures, [{gameId: 'g2', eventId: eventId(2),
    error: 'SportyBet event sr:match:2 returned bizCode 19411 (Event is not available)'}]);
  db.close();
});

test('a dry run with a refused game still says it was a dry run', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1, 1)), {onEvent: id => (id === eventId(1) ? response(REFUSED) : null)});
  const single = await capture(db, fetchImpl, {dryRun: true});
  const cycle = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, dryRun: true, fetchImpl});
  assert.deepEqual([single, cycle].map(item => [item.status, item.dryRun]),
    [['completed-with-warnings', true], ['completed-with-warnings', true]]);
  assert.equal(priced(db, 'g2'), 0);
  assert.equal((await capture(db, fetchImpl)).dryRun, false);
  db.close();
});

test('reports a failed capture when every game is refused', async () => {
  const db = openDb(':memory:');
  const {fetchImpl, calls} = feed(seed(db, hours(1, 1, 1, 1, 1)), {onEvent: () => response(REFUSED)});
  const result = await capture(db, fetchImpl);
  assert.equal(result.status, 'failed');
  assert.equal(result.failures.length, 5);
  assert.equal(calls.events.length, 5, 'a refusal is an answer, so each game is still tried');
  db.close();
});

test('stops asking after three requests in a row get no answer', async () => {
  const db = openDb(':memory:');
  const {fetchImpl, calls} = feed(seed(db, hours(1, 1, 1, 1, 1, 1)), {onEvent: id => {
    if (id === eventId(1)) return null;
    throw new TypeError('fetch failed', {cause: {code: 'ECONNRESET'}});
  }});
  const result = await capture(db, fetchImpl);
  assert.equal(calls.events.length, 4);
  assert.equal(priced(db, 'g1'), 1, 'prices read before the outage are kept');
  assert.equal(result.failures[0].error, 'SportyBet event sr:match:2 request failed: fetch failed (ECONNRESET)');
  assert.equal(result.notTried, 2);
  db.close();
});

test('an answered request resets the count of unanswered requests', async () => {
  const db = openDb(':memory:');
  const down = new Set([1, 2, 4, 5].map(eventId));
  const {fetchImpl, calls} = feed(seed(db, hours(1, 1, 1, 1, 1, 1)), {onEvent: id => (down.has(id) ? response({}, 503) : null)});
  const result = await capture(db, fetchImpl);
  assert.equal(calls.events.length, 6);
  assert.equal(result.notTried, 0);
  assert.equal(result.captures.length, 2);
  db.close();
});

test('a database error still stops the capture', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1)));
  db.exec("CREATE TRIGGER locked BEFORE INSERT ON market_lines BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
  await assert.rejects(capture(db, fetchImpl), /database is locked/);
  db.close();
});

test('names the games list page and the SportyBet message when the list is refused', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1)), {onList: () => response(REFUSED)});
  await assert.rejects(capture(db, fetchImpl), {message: 'SportyBet games list page 1 returned bizCode 19411 (Event is not available)'});
  db.close();
});

test('reports the SportyBet code and message sent with an HTTP error', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1)), {onEvent: () => response({bizCode: 19000, message: 'Unknown event'}, 422)});
  const result = await capture(db, fetchImpl);
  assert.equal(result.failures[0].error, 'SportyBet event sr:match:1 returned HTTP 422, bizCode 19000 (Unknown event)');
  db.close();
});

test('tells a body that is not JSON apart from a reply cut off by a timeout', async () => {
  const db = openDb(':memory:');
  const bad = error => ({ok: true, status: 200, json: async () => { throw error; }});
  const {fetchImpl} = feed(seed(db, hours(1, 1)), {onEvent: id => bad(id === eventId(1)
    ? new SyntaxError('Unexpected token <') : new DOMException('The operation was aborted due to timeout', 'TimeoutError'))});
  const result = await capture(db, fetchImpl);
  assert.deepEqual(result.failures.map(item => item.error), [
    'SportyBet event sr:match:1 did not return JSON',
    'SportyBet event sr:match:2 request failed: The operation was aborted due to timeout',
  ]);
  db.close();
});

test('a games list failure in one window does not lose the other windows', async () => {
  const db = openDb(':memory:');
  const {fetchImpl} = feed(seed(db, hours(1, 24)), {onList: attempt => (attempt === 1 ? response(REFUSED) : null)});
  const result = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl});
  assert.equal(result.status, 'completed-with-warnings');
  assert.deepEqual([priced(db, 'g1'), priced(db, 'g2')], [0, 1]);
  assert.deepEqual(result.failures, [{captureWindow: 't1',
    error: 'SportyBet games list page 1 returned bizCode 19411 (Event is not available)'}]);
  db.close();
});

test('the cycle collects refused games from its windows and stops at an outage', async () => {
  const db = openDb(':memory:');
  const events = seed(db, hours(1, 1, 1, 24));
  const refused = feed(events, {onEvent: id => (id === eventId(1) ? response(REFUSED) : null)});
  const partial = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl: refused.fetchImpl});
  assert.equal(partial.status, 'completed-with-warnings');
  assert.deepEqual(partial.failures.map(item => [item.captureWindow, item.gameId]), [['t1', 'g1']]);
  assert.equal(partial.captures.length, 2);

  const outage = feed(events, {onEvent: () => { throw new TypeError('fetch failed'); }});
  const down = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl: outage.fetchImpl});
  assert.equal(down.status, 'failed');
  assert.equal(outage.calls.events.length, 3, 'the later window is not tried during an outage');
  assert.deepEqual(down.skippedWindows, ['t24']);
  db.close();
});

test('stops after three unanswered games list requests across windows', async () => {
  const db = openDb(':memory:');
  const {fetchImpl, calls} = feed(seed(db, hours(0, 0.25, 1, 24)), {onList: () => { throw new TypeError('fetch failed'); }});
  const result = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl});
  assert.equal(result.status, 'failed');
  assert.equal(calls.list, 3);
  assert.equal(result.failures.length, 3);
  assert.deepEqual(result.skippedWindows, ['t24']);
  db.close();
});

test('an answered list page resets the count before a later page fails', async () => {
  const db = openDb(':memory:');
  const events = seed(db, hours(0, 0.25, 1, 24));
  const down = () => { throw new TypeError('fetch failed'); };
  const pageOne = () => response({bizCode: 10000, data: {totalNum: 99, tournaments: [{id: 'sr:tournament:138', name: 'Euroleague', events}]}});
  // Two windows fail on page 1. The third (t1) gets page 1 and fails on page 2, which is one failure in a row.
  // The fourth (t24) is therefore still tried, reads its own complete list, and prices g4.
  const {fetchImpl} = feed(events, {onList: attempt => ([down, down, pageOne, down][attempt - 1] || (() => null))()});
  const result = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl});
  assert.equal(result.failures.at(-1).error, 'SportyBet games list page 2 request failed: fetch failed');
  assert.deepEqual(result.skippedWindows, []);
  assert.equal(priced(db, 'g4'), 1);
  db.close();
});

test('counts unanswered requests across windows', async () => {
  const db = openDb(':memory:');
  const {fetchImpl, calls} = feed(seed(db, hours(1, 1, 24, 24)), {onEvent: () => { throw new TypeError('fetch failed'); }});
  const result = await runSportyBetBasketballCaptureCycle({db, env: ENV, now: NOW, fetchImpl});
  assert.equal(calls.events.length, 3, 'a games list read from the cache is not an answer');
  assert.equal(result.notTried, 1);
  db.close();
});

test('the scheduler logs each refused game on one line and still refreshes predictions', async () => {
  const warnings = [];
  let refreshed = 0;
  const failures = Array.from({length: 7}, (_, index) => ({captureWindow: 't1', gameId: `g${index}`, eventId: eventId(index),
    error: `SportyBet event ${eventId(index)} returned bizCode 19411 (line one\nline two)`}));
  const scheduler = createMarketCaptureScheduler({
    db: {}, env: ENV,
    runCycle: async () => ({status: 'succeeded'}),
    runSportyBetBasketballCycle: async () => ({status: 'completed-with-warnings', captures: [], failures, notTried: 2, skippedWindows: ['t24']}),
    runSportyBetRefresh: () => { refreshed += 1; return {status: 'succeeded'}; },
    logger: {info() {}, error() {}, warn: text => warnings.push(text)},
  });
  const result = await scheduler.tick();
  assert.equal(result.status, 'completed-with-warnings');
  assert.equal(refreshed, 1);
  assert.equal(warnings.length, 7, 'five failures, a count of the rest, and what was not tried');
  assert.equal(warnings[0], 'SportyBet basketball capture (t1) skipped game g0: SportyBet event sr:match:0 returned bizCode 19411 (line one line two)');
  assert.equal(warnings[5], 'SportyBet basketball capture had 2 more failures');
  assert.equal(warnings[6], 'SportyBet basketball capture stopped early: SportyBet did not answer, 2 games and windows t24 not tried');
});
