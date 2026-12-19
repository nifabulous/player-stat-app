'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes} = require('../server/football-market-quotes');
const {LINE_DISTRIBUTIONS} = require('../server/football-predictions');
const {parseArgs, main} = require('../server/run-football-calibration-benchmark');

const ROOT = path.join(__dirname, '..');

function pythonWithNumpy() {
  return spawnSync('python3', ['-c', 'import numpy'], {encoding: 'utf8'}).status === 0;
}

// One settled Premier League match with a stored model 2.0 forecast and a total goals pair written before the cutoff.
function databaseFile(dir) {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away');
    INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status, home_score, away_score, result_observed_at)
      VALUES ('fm_1', 1000001, '2026-12-05', '2026-12-05T15:00:00.000Z', 'ft_home', 'ft_away', 'finished', 2, 1, '2026-12-05T17:05:00.000Z');
    INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status)
      VALUES ('run_1', 'premier-league', '2026/27', 'football-poisson-form', '2.0', '2026-12-05T13:00:00.000Z', '2026-12-05T13:00:00.000Z', 1, 'succeeded');
  `);
  db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, settled_at)
    VALUES ('fp_1', 'run_1', 'fm_1', '2026-12-05T13:00:00.000Z', '2026-12-05T13:00:00.000Z', '{}', ?, '2026-12-06T08:00:00.000Z')`)
    .run(JSON.stringify({model: {name: 'football-poisson-form', version: '2.0', rho: -0.1},
      expectedGoals: {home: 1.6, away: 1.1, total: 2.7}, lineDistributions: LINE_DISTRIBUTIONS}));
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    {market: 'total_goals', selection: 'Over 2.5', odds: 1.9, line: 2.5, quoteKey: 'o25'},
    {market: 'total_goals', selection: 'Under 2.5', odds: 1.9, line: 2.5, quoteKey: 'u25'},
  ]});
  db.exec("UPDATE football_market_quotes SET imported_at = '2026-12-05T12:00:01.000Z'");
  const file = path.join(dir, 'app.db');
  db.exec(`VACUUM INTO '${file}'`);
  db.close();
  return file;
}

function quiet() {
  const errors = [];
  return {io: {stdout: {write() {}}, stderr: {write: text => errors.push(text)}, env: {}}, errors};
}

test('parses export pass-through options and rejects bad values', () => {
  const options = parseArgs(['--db', 'a.db', '--out', 'r.json', '--markdown', 'r.md', '--keep-export', 'rows.jsonl',
    '--assume-imported-at-capture', '--frozen-only', '--max-quote-age-hours', '12', '--python', 'python3.14']);
  assert.deepEqual({db: options.db, out: options.out, markdown: options.markdown, keepExport: options.keepExport,
    assume: options.assumeImportedAtCapture, frozen: options.frozenOnly, hours: options.maxQuoteAgeHours, python: options.python},
  {db: 'a.db', out: 'r.json', markdown: 'r.md', keepExport: 'rows.jsonl', assume: true, frozen: true, hours: 12, python: 'python3.14'});
  assert.throws(() => parseArgs(['--max-quote-age-hours', '-1']), /positive/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown option/);
});

test('refuses to run without its inputs or over an existing file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-benchmark-test-'));
  const dbPath = databaseFile(dir);
  const {io} = quiet();
  assert.equal(main(['--db', dbPath], io), 2);
  assert.equal(main(['--db', path.join(dir, 'missing.db'), '--out', path.join(dir, 'r.json')], io), 2);
  const before = fs.readFileSync(dbPath);
  for (const flag of ['--out', '--markdown', '--keep-export']) {
    const args = ['--db', dbPath, '--out', path.join(dir, 'new.json'), flag, dbPath];
    assert.equal(main(args, io), 2, flag);
  }
  assert.deepEqual(fs.readFileSync(dbPath), before);
  assert.equal(fs.existsSync(path.join(dir, 'new.json')), false);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('exports and benchmarks in one step against the registered primary test', t => {
  if (!pythonWithNumpy()) { t.skip('python3 with numpy is not available'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-benchmark-test-'));
  const dbPath = databaseFile(dir);
  const out = path.join(dir, 'report.json');
  const md = path.join(dir, 'report.md');
  const kept = path.join(dir, 'rows.jsonl');
  const {io, errors} = quiet();
  assert.equal(main(['--db', dbPath, '--out', out, '--markdown', md, '--keep-export', kept], io), 0, errors.join(''));
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  // The registered primary pools competitions and counts only matches from its cutoff on; this December 5 match is
  // before it, so it appears only as an exploratory group.
  assert.deepEqual(report.primary.registration.pool, ['competition']);
  assert.equal(report.primary.status, 'no-rows');
  assert.deepEqual(report.exploratory.map(entry => [entry.group.competition, entry.eligible]), [['Premier League', 1]]);
  assert.match(fs.readFileSync(md, 'utf8'), /^# Football calibration benchmark/);
  assert.equal(fs.readFileSync(kept, 'utf8').trim().split('\n').length, 1);
  assert.equal(JSON.parse(errors[0]).export.rows, 1);
  fs.rmSync(dir, {recursive: true, force: true});
});

test('the benchmark Python tests pass', t => {
  if (!pythonWithNumpy()) { t.skip('python3 with numpy is not available'); return; }
  const run = spawnSync('python3', ['-m', 'unittest', 'ml.test_football_calibration_benchmark'], {cwd: ROOT, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
});
