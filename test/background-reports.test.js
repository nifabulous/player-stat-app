'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {seedSample} = require('../server/seed');
const {importHistoricalDataset} = require('../server/history');
const {createServer} = require('../server/index');
const {ensureCompetitionRegistry} = require('../server/competition-route');
const {createBackgroundReports, defaultReportUrls, reportKey} = require('../server/background-reports');

const historyFixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'historical-football.json'), 'utf8'));
const at = pathname => new URL(pathname, 'http://localhost');
const settle = () => new Promise(resolve => setImmediate(resolve));

// A worker that answers only when the test tells it to.
function harness(t, {urls = []} = {}) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const clock = {now: 1_000_000};
  const workers = [];
  const reports = createBackgroundReports({
    db, urls, now: () => clock.now, logger: {},
    createWorker: () => {
      const worker = Object.assign(new EventEmitter(), {
        asked: [], terminated: false,
        postMessage(message) { this.asked.push(message); },
        async terminate() { this.terminated = true; },
        reply(body, status = 200) {
          this.emit('message', {id: this.asked.at(-1).id, status, body, headers: {'content-type': 'application/json', 'cache-control': 'private'}});
        },
      });
      workers.push(worker);
      return worker;
    },
  });
  t.after(() => reports.stop());
  const get = async pathname => {
    let sent = null;
    const handled = await reports.respond(at(pathname), (status, body, type, options) => { sent = {status, body, options}; });
    return handled ? sent : null;
  };
  const write = () => db.prepare("INSERT INTO meta (key, value) VALUES ('probe', '1') ON CONFLICT(key) DO UPDATE SET value = value || '1'").run();
  return {db, clock, workers, reports, get, write};
}

async function firstReport(h, pathname, body) {
  const pending = h.get(pathname);
  await settle();
  h.workers.at(-1).reply(body);
  return pending;
}

test('only slow reports are served this way, never prices or picks', t => {
  const {reports} = harness(t);
  for (const pathname of ['/api/history', '/api/competitions?sport=football', '/api/predictions/health', '/api/football/market-evaluation']) {
    assert.equal(reports.handles(at(pathname)), true, pathname);
  }
  for (const pathname of ['/api/edges', '/api/edges/paper', '/api/slate', '/api/predictions', '/api/football/predictions', '/api/football/player-props',
    '/api/football/market-quotes', '/api/ticket-plan', '/api/slip-xray', '/api/history?id=1', '/api/status']) {
    assert.equal(reports.handles(at(pathname)), false, pathname);
  }
});

test('without a way to detect open transactions the server answers every request itself', () => {
  const reports = createBackgroundReports({db: {}, urls: ['/api/history'], createWorker: () => assert.fail('no worker may start')});
  assert.equal(reports.handles(at('/api/history')), false);
  reports.start();
});

test('parameter order does not create a second report', () => {
  assert.equal(reportKey(at('/api/predictions/health?season=2026%2F27&sport=basketball')), reportKey(at('/api/predictions/health?sport=basketball&season=2026/27')));
});

test('a page gets the last report at once while writes continue, and the rebuild starts when they stop', async t => {
  const h = harness(t);
  assert.equal((await firstReport(h, '/api/history', 'old')).body, 'old');
  h.reports.tick();
  h.write();
  assert.equal((await h.get('/api/history')).body, 'old');
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 1, 'no rebuild during a burst of writes');
  h.clock.now += 10_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 2);
  assert.equal((await h.get('/api/history')).body, 'old', 'the old report is served during the rebuild');
  h.workers[0].reply('new');
  const fresh = await h.get('/api/history');
  assert.equal(fresh.body, 'new');
  assert.equal(fresh.options.headers['x-report-built-at'], new Date(h.clock.now).toISOString());
  h.clock.now += 7 * 60_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 2, 'nothing is rebuilt soon without a write');
  h.clock.now += 60_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 3, 'a report also has an age limit, because model health reads a file');
  assert.equal(h.workers[0].asked[1].reread, false);
  assert.equal(h.workers[0].asked[2].reread, true, 'the worker must not answer from its own cache');
});

test('a write during a rebuild leaves the report out of date', async t => {
  const h = harness(t);
  await firstReport(h, '/api/history', 'one');
  h.write();
  h.reports.tick();
  h.clock.now += 10_000;
  h.reports.tick();
  h.write();
  h.workers[0].reply('two');
  h.reports.tick();
  h.clock.now += 10_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 3);
});

test('a report built while a transaction is open is rebuilt after the commit', async t => {
  const h = harness(t);
  h.db.exec('BEGIN');
  h.write();
  await firstReport(h, '/api/history', 'before commit');
  h.db.exec('COMMIT');
  h.reports.tick();
  h.clock.now += 10_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 2);
});

test('long imports still get a rebuild every two minutes', async t => {
  const h = harness(t);
  await firstReport(h, '/api/history', 'old');
  for (let elapsed = 0; elapsed < 120_000; elapsed += 5_000) {
    h.write();
    h.reports.tick();
    h.clock.now += 5_000;
  }
  assert.equal(h.workers[0].asked.length, 1);
  h.write();
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 2);
});

test('a report older than ten minutes is not served, even when nothing was written', async t => {
  const h = harness(t);
  await firstReport(h, '/api/history', 'old');
  h.clock.now += 10 * 60_000 + 1;
  const pending = h.get('/api/history');
  await settle();
  h.workers[0].reply('new');
  assert.equal((await pending).body, 'new');
});

test('a waiting page goes before queued rebuilds', async t => {
  const h = harness(t, {urls: ['/api/history', '/api/football/match-datasets', '/api/competitions?sport=football']});
  h.reports.tick();
  const pending = h.get('/api/predictions/health');
  await settle();
  h.workers[0].reply('history');
  assert.equal(h.workers[0].asked.at(-1).url, '/api/predictions/health');
  h.workers[0].reply('health');
  assert.equal((await pending).body, 'health');
});

test('a rejected request is passed on and not kept', async t => {
  const h = harness(t);
  const pending = h.get('/api/predictions/health?season=bad');
  await settle();
  h.workers[0].reply('{"error":"season must be YYYY/YY"}', 400);
  assert.equal((await pending).status, 400);
  void h.get('/api/predictions/health?season=bad');
  await settle();
  assert.equal(h.workers[0].asked.length, 2);
});

test('when the worker fails the server builds the payload itself, and a new worker starts later', async t => {
  const h = harness(t);
  const pending = h.get('/api/history');
  await settle();
  h.workers[0].emit('error', new Error('out of memory'));
  assert.equal(await pending, null);
  assert.equal(await h.get('/api/history'), null);
  assert.equal(h.workers.length, 1);
  h.clock.now += 60_000;
  assert.equal((await firstReport(h, '/api/history', 'back')).body, 'back');
  assert.equal(h.workers.length, 2);
});

test('a worker that cannot start leaves the server to build the payload', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  let starts = 0;
  const reports = createBackgroundReports({db, urls: ['/api/history'], logger: {}, createWorker: () => { starts++; throw new Error('no threads left'); }});
  reports.tick();
  assert.equal(await reports.respond(at('/api/history'), () => assert.fail('nothing to send')), false);
  assert.equal(starts, 1, 'the next try waits');
  await reports.stop();
});

test('the worker ends when idle to free its memory, and starts again for the next rebuild', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const h = harness(t);
  await firstReport(h, '/api/history', 'one');
  t.mock.timers.tick(4_000);
  await firstReport(h, '/api/predictions/health', 'two');
  t.mock.timers.tick(4_000);
  assert.equal(h.workers[0].terminated, false, 'new work restarts the wait');
  t.mock.timers.tick(1_000);
  assert.equal(h.workers[0].terminated, true);
  h.workers[0].emit('exit', 1);
  assert.equal((await h.get('/api/history')).body, 'one', 'finished reports stay available');
  assert.equal((await firstReport(h, '/api/football/match-datasets', 'three')).body, 'three', 'ending an idle worker is not a failure');
  assert.equal(h.workers.length, 2);
});

test('a failed rebuild keeps the last report and waits a minute before the next try', async t => {
  const h = harness(t);
  await firstReport(h, '/api/history', 'old');
  h.write();
  h.reports.tick();
  h.clock.now += 10_000;
  h.reports.tick();
  h.workers[0].reply('{"error":"internal server error"}', 500);
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 2);
  assert.equal((await h.get('/api/history')).body, 'old');
  h.clock.now += 60_000;
  h.reports.tick();
  assert.equal(h.workers[0].asked.length, 3);
});

test('stopping releases waiting pages and ends the worker', async t => {
  const h = harness(t);
  const pending = h.get('/api/history');
  await settle();
  await h.reports.stop();
  assert.equal(await pending, null);
  assert.equal(h.workers[0].terminated, true);
});

test('the real worker returns the same payloads as the server and never writes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-reports-'));
  const file = path.join(dir, 'app.db');
  const db = openDb(file);
  seedSample(db, 'basketball');
  ensureCompetitionRegistry(db);
  const reports = createBackgroundReports({db, file});
  const servers = [createServer({db, env: {}}), createServer({db, env: {}, reports})];
  t.after(async () => {
    await reports.stop();
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const bases = [];
  for (const server of servers) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    bases.push(`http://127.0.0.1:${server.address().port}`);
  }
  const before = db.prepare('PRAGMA data_version').get().data_version;
  for (const url of [...defaultReportUrls(db), '/api/football/market-evaluation', '/api/predictions/health?season=bad']) {
    const [direct, background] = await Promise.all(bases.map(base => fetch(base + url)));
    assert.equal(background.status, direct.status, url);
    assert.equal(background.status, url.endsWith('=bad') ? 400 : 200, url);
    assert.equal(background.headers.get('cache-control'), direct.headers.get('cache-control'), url);
    assert.ok(background.headers.get('x-report-built-at'), url);
    assert.equal(await background.text(), await direct.text(), url);
  }
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, before);

  // The worker keeps its own cache, which must notice a commit made by the server.
  importHistoricalDataset(db, {...historyFixture, season: '2020'});
  let clock = Date.now();
  const later = createBackgroundReports({db, file, now: () => clock});
  t.after(() => later.stop());
  const read = async () => {
    let body;
    await later.respond(at('/api/history'), (status, text) => { body = text; });
    return JSON.parse(body).datasets.map(dataset => dataset.season);
  };
  assert.deepEqual(await read(), ['2020']);
  importHistoricalDataset(db, {...historyFixture, season: '2021'});
  later.tick();
  clock += 10_000;
  later.tick();
  for (let i = 0; i < 100 && (await read()).length < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await read(), ['2020', '2021']);
});
