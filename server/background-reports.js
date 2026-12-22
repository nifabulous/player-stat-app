'use strict';

// Keeps the slow reports ready.
//
// A price capture writes for about 40 seconds every few minutes, and each write makes every cached payload stale. The
// reports below take seconds to rebuild but change little, so a worker thread rebuilds them once the writes stop, and
// a page gets the last finished report at once. Prices, picks, player props and the slate are not listed here: they
// always go through read-cache.js, which never serves a payload older than the last write.
const path = require('node:path');
const {Worker} = require('node:worker_threads');
const {readSportMeta} = require('./db');
const {listFootballMatchDatasets} = require('./football-matches');
const {dbVersion} = require('./read-cache');

const REPORT_PATHS = new Set([
  '/api/history', '/api/competitions',
  '/api/football/match-datasets', '/api/football/market-evaluation', '/api/football/predictions/evaluation',
  '/api/predictions/health', '/api/predictions/evaluation', '/api/predictions/training-readiness', '/api/performance/report',
]);
const TICK_MS = 5_000;
const QUIET_MS = 10_000; // Rebuild after this long without a write.
const BUSY_REFRESH_MS = 2 * 60_000; // Rebuild anyway when writes never pause, for example during a long import.
const MAX_AGE_MS = 10 * 60_000; // Never serve a report older than this.
// Rebuild at this age even without a write: model health also reads the challenger report file.
const AGE_REFRESH_MS = 8 * 60_000;
const KEEP_VIEWED_MS = 24 * 60 * 60_000;
const MAX_REPORTS = 24;
const JOB_TIMEOUT_MS = 2 * 60_000;
const RETRY_MS = 60_000;
const IDLE_MS = 5_000; // The worker holds hundreds of megabytes, so it ends when it has had no work for this long.

function reportKey(url) {
  const params = new URLSearchParams(url.searchParams);
  params.sort();
  const query = params.toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

// The reports that the History, System and Predictions pages open with.
function defaultReportUrls(db) {
  const season = encodeURIComponent(readSportMeta(db, 'basketball').season || '2026/27');
  const urls = ['/api/history', '/api/competitions?sport=basketball', '/api/competitions?sport=football', '/api/football/match-datasets',
    `/api/predictions/health?sport=basketball&season=${season}`,
    `/api/predictions/evaluation?sport=basketball&season=${season}&scope=season`,
    `/api/predictions/training-readiness?sport=basketball&season=${season}`,
    `/api/performance/report?sport=basketball&season=${season}`];
  const football = listFootballMatchDatasets(db).find(dataset => dataset.competition === 'Premier League');
  if (football) {
    const scope = new URLSearchParams({competition: football.competition, season: football.season});
    urls.push(`/api/football/market-evaluation?${scope}`, `/api/football/predictions/evaluation?${scope}&status=settled`);
  }
  return urls;
}

function createBackgroundReports({
  db, file, urls = [], now = Date.now, logger = console,
  createWorker = () => new Worker(path.join(__dirname, 'report-worker.js'), {workerData: {file}}),
} = {}) {
  const reports = new Map(); // key: {reply, version, builtAt, viewedAt}
  const jobs = new Map(); // key: {key, waiting, reread, promise, resolve}, in the order they run
  const failures = new Map(); // key: time of the last failed rebuild, for reports that tick() keeps ready
  const pinned = new Set(urls.map(url => reportKey(new URL(url, 'http://localhost'))));
  let worker = null, active = null, timer = null, stopped = false, failedAt = -Infinity, nextId = 1;
  let seenVersion = null, changedAt = 0, idleTimer = null;

  // An open transaction has already moved total_changes(), but the worker cannot see its rows and the commit does not
  // move the counter again. A report built then must not count as up to date. Node.js before 22.16 cannot say whether
  // a transaction is open, so there every request goes to the server as if this module did not exist.
  const supported = typeof db.isTransaction === 'boolean';
  const currentVersion = () => (db.isTransaction ? null : dbVersion(db));

  function finish(job, reply) {
    clearTimeout(job.timeout);
    jobs.delete(job.key);
    if (active === job) active = null;
    const usable = reply && reply.status < 500 ? reply : null;
    if (!usable && (reports.has(job.key) || pinned.has(job.key))) failures.set(job.key, now());
    if (usable?.status === 200) {
      failures.delete(job.key);
      const viewedAt = reports.get(job.key)?.viewedAt ?? now();
      reports.delete(job.key);
      reports.set(job.key, {reply: usable, version: job.version, builtAt: job.startedAt, viewedAt});
      trim();
    }
    job.resolve(usable);
    runNext();
    if (!active) {
      idleTimer = setTimeout(releaseWorker, IDLE_MS);
      idleTimer.unref?.();
    }
  }

  function releaseWorker() {
    const released = worker;
    worker = null; // Its exit event no longer counts as a failure.
    return released?.terminate();
  }

  function trim() {
    const removable = [...reports].filter(([key]) => !pinned.has(key)).sort((a, b) => a[1].viewedAt - b[1].viewedAt);
    for (const [key, report] of removable) {
      if (reports.size > MAX_REPORTS || now() - report.viewedAt > KEEP_VIEWED_MS) reports.delete(key);
    }
  }

  function workerFailed(failedWorker, error) {
    if (worker !== failedWorker) return;
    worker = null;
    if (stopped) return;
    failedAt = now();
    logger.warn?.(`Background reports stopped and will restart: ${error.message}`);
    abandonJobs();
  }

  function abandonJobs() {
    active = null;
    for (const job of jobs.values()) {
      clearTimeout(job.timeout);
      job.resolve(null);
    }
    jobs.clear();
  }

  function startWorker() {
    const started = createWorker();
    worker = started;
    started.on('message', reply => { if (worker === started && active?.id === reply.id) finish(active, reply); });
    started.on('error', error => workerFailed(started, error));
    started.on('exit', code => workerFailed(started, new Error(`worker exited with code ${code}`)));
  }

  // One job at a time. A page that waits goes before a background rebuild.
  function runNext() {
    if (active || stopped || !jobs.size) return;
    clearTimeout(idleTimer);
    const waiting = [...jobs.values()];
    active = waiting.find(job => job.waiting) || waiting[0];
    try {
      if (!worker) startWorker();
    } catch (error) {
      workerFailed(worker, error);
      return;
    }
    const started = worker;
    active.id = nextId++;
    active.startedAt = now();
    // Read before the worker starts, so a write during the rebuild leaves the report marked as out of date.
    active.version = currentVersion();
    active.timeout = setTimeout(() => {
      workerFailed(started, new Error('a report took too long'));
      void started.terminate();
    }, JOB_TIMEOUT_MS);
    active.timeout.unref?.();
    started.postMessage({id: active.id, url: active.key, reread: active.reread});
  }

  // reread tells the worker to drop its own cached payloads, which only a database write clears.
  function build(key, {waiting = false, reread = false} = {}) {
    if (stopped || now() - failedAt < RETRY_MS) return Promise.resolve(null);
    let job = jobs.get(key);
    if (!job) {
      job = {key, waiting, reread};
      job.promise = new Promise(resolve => { job.resolve = resolve; });
      jobs.set(key, job);
    }
    job.waiting ||= waiting;
    job.reread ||= reread;
    runNext();
    return job.promise;
  }

  function tick() {
    const version = currentVersion();
    if (stopped || version === null) return;
    if (version !== seenVersion) { seenVersion = version; changedAt = now(); }
    const quiet = now() - changedAt >= QUIET_MS;
    const mayRetry = key => now() - (failures.get(key) ?? -Infinity) >= RETRY_MS;
    trim();
    for (const [key, report] of reports) {
      const age = now() - report.builtAt;
      const changed = report.version !== version && (quiet || age >= BUSY_REFRESH_MS);
      if (mayRetry(key) && (changed || age >= AGE_REFRESH_MS)) void build(key, {reread: age >= AGE_REFRESH_MS});
    }
    for (const key of pinned) {
      if (!reports.has(key) && mayRetry(key)) void build(key);
    }
  }

  return {
    // A history request with an id reads one stored season, which is not a report.
    handles: url => supported && REPORT_PATHS.has(url.pathname) && !(url.pathname === '/api/history' && url.searchParams.has('id')),
    // Sends the report and returns true, or returns false when the caller must build the payload itself.
    async respond(url, send) {
      const key = reportKey(url);
      const report = reports.get(key);
      let reply = null, builtAt = now();
      if (report) {
        report.viewedAt = now();
        if (now() - report.builtAt <= MAX_AGE_MS) ({reply, builtAt} = report);
      }
      reply ||= await build(key, {waiting: true, reread: Boolean(report)});
      if (!reply) return false;
      send(reply.status, reply.body, reply.headers['content-type'], {
        cacheControl: reply.headers['cache-control'],
        headers: {'x-report-built-at': new Date(builtAt).toISOString()},
      });
      return true;
    },
    start() {
      if (timer || stopped || !supported) return;
      tick();
      timer = setInterval(tick, TICK_MS);
      timer.unref?.();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(idleTimer);
      abandonJobs();
      await releaseWorker();
    },
    tick,
  };
}

module.exports = {REPORT_PATHS, createBackgroundReports, defaultReportUrls, reportKey};
