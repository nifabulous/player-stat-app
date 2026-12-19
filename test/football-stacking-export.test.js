'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes, hasImportedAtColumn} = require('../server/football-market-quotes');
const {modelProbabilityForQuote} = require('../server/football-quote-model');
const {LINE_DISTRIBUTIONS} = require('../server/football-predictions');
const {spawnSync} = require('node:child_process');
const {exportFootballStackingRows, parseArgs, main} = require('../server/football-stacking-export');

const KICKOFF = '2026-12-05T15:00:00.000Z';
const CUTOFF = '2026-12-05T13:00:00.000Z';

function forecastJson({distributions = true, rho = -0.1} = {}) {
  return JSON.stringify({
    model: {name: 'football-poisson-form', version: '2.0', ...(rho === null ? {} : {rho})},
    expectedGoals: {home: 1.6, away: 1.1, total: 2.7},
    expectedCorners: {home: 5.5, away: 4.5, total: 10},
    expectedCards: {home: 2, away: 2.2, total: 4.2},
    goalKicks: {available: false, reason: 'no-goal-kick-columns'},
    ...(distributions ? {lineDistributions: LINE_DISTRIBUTIONS} : {}),
  });
}


function fixture({generatedAt = CUTOFF, distributions = true, rho = -0.1, resultObservedAt = '2026-12-05T17:05:00.000Z', importedAtColumn = true} = {}) {
  const db = openDb(':memory:');
  // Migration 034 adds imported_at when the database opens; without it the database is from before that migration.
  if (!importedAtColumn) db.exec('ALTER TABLE football_market_quotes DROP COLUMN imported_at');
  db.exec(`
    INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away');
  `);
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, status,
      home_score, away_score, result_observed_at)
    VALUES ('fm_1', 1000001, '2026-12-05', ?, 'ft_home', 'ft_away', 'finished', 2, 1, ?)`).run(KICKOFF, resultObservedAt);
  db.exec(`INSERT INTO football_match_team_stats (match_id, team_id, source, corners, yellow_cards, red_cards)
    VALUES ('fm_1', 'ft_home', 'fixture', 6, 2, 0), ('fm_1', 'ft_away', 'fixture', 3, 1, 1)`);
  db.prepare(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at,
      cutoff_at, horizon, status) VALUES ('run_1', 'premier-league', '2026/27', 'football-poisson-form', '2.0', ?, ?, 1, 'succeeded')`)
    .run(generatedAt, CUTOFF);
  db.prepare(`INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json, settled_at)
    VALUES ('fp_1', 'run_1', 'fm_1', ?, ?, '{}', ?, '2026-12-06T08:00:00.000Z')`).run(generatedAt, CUTOFF, forecastJson({distributions, rho}));
  return db;
}

function pair(market, line, over, under, entityKey = '') {
  const entityType = entityKey ? 'team' : 'match';
  return [
    {market, selection: `Over ${line}`, odds: over, line, quoteKey: `${market}-over-${line}`, entityType, entityKey},
    {market, selection: `Under ${line}`, odds: under, line, quoteKey: `${market}-under-${line}`, entityType, entityKey},
  ];
}

function rowsOf(result) {
  return result.rows;
}

// Writes quotes, then sets their recorded write time (the importer always uses the database clock) to the capture
// time or a later time given, as a capture cycle would have written them then.
function put(db, capturedAt, quotes, {snapshot = 'pre_close', importedAt = capturedAt} = {}) {
  const written = importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt, snapshot, quotes});
  if (hasImportedAtColumn(db)) {
    db.prepare('UPDATE football_market_quotes SET imported_at = ? WHERE match_id = ? AND snapshot = ? AND captured_at = ?')
      .run(importedAt, 'fm_1', snapshot, capturedAt);
  }
  return written;
}

test('pairs each line with the latest two-sided quote the forecast could see, priced from the stored forecast', () => {
  const db = fixture();
  put(db, '2026-12-05T12:00:00.000Z', [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('home_corners_total', 5.5, 1.85, 1.95, 'home'),
    ...pair('total_goals', 3, 2.4, 1.55),
  ], {snapshot: 'pre_close'});
  // Captured after the cutoff, so the forecast could not have seen it.
  put(db, '2026-12-05T14:30:00.000Z', [
    ...pair('total_goals', 2.5, 1.6, 2.3),
    ...pair('cards_total', 4.5, 1.9, 1.9),
  ], {snapshot: 'close'});

  const exportStart = Date.now();
  const result = exportFootballStackingRows(db, {now: '2026-12-05T18:00:00.000Z'});
  const exportEnd = Date.now();
  const rows = rowsOf(result);
  assert.equal(rows.length, 2);
  const goals = rows.find(row => row.market === 'total_goals');
  assert.deepEqual({over: goals.over, under: goals.under, line: goals.line, entity: goals.entity, actual: goals.actual},
    {over: 1.9, under: 1.9, line: 2.5, entity: 'match', actual: 3});
  const forecast = JSON.parse(forecastJson());
  assert.equal(goals.raw, modelProbabilityForQuote({forecast, family: 'total_goals', selection: 'over', line: 2.5}).probability);
  assert.deepEqual({sport: goals.sport, source: goals.source, product: goals.product, competition: goals.competition,
    modelVersion: goals.modelVersion, probabilitySource: goals.probabilitySource},
  {sport: 'football', source: 'sportybet', product: 'standalone', competition: 'Premier League', modelVersion: '2.0', probabilitySource: 'frozen'});
  // The evaluator requires captured <= imported <= cutoff <= generated < start < settled.
  const order = ['captured', 'imported', 'cutoff', 'generated', 'start', 'settled'].map(key => Date.parse(goals[key]));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order[3] < order[4]);
  assert.deepEqual({settled: goals.settled, source: goals.settledAtSource}, {settled: '2026-12-05T17:05:00.000Z', source: 'result-observed'});
  // The capture after the cutoff is the closing price for closing-line value; it never feeds the forecast.
  assert.deepEqual({over: goals.closeOver, under: goals.closeUnder, at: goals.closeCaptured},
    {over: 1.6, under: 2.3, at: '2026-12-05T14:30:00.000Z'});

  const corners = rows.find(row => row.market === 'home_corners_total');
  assert.equal(corners.closeOver, null);
  assert.deepEqual({entity: corners.entity, actual: corners.actual}, {entity: 'ft_home', actual: 6});
  // Team statistics have no arrival time, so their lines count as known only from the real export time, which a
  // caller cannot set.
  assert.equal(corners.settledAtSource, 'export-time');
  const settledMs = Date.parse(corners.settled);
  assert.ok(settledMs >= exportStart && settledMs <= exportEnd, corners.settled);
  assert.equal(result.counts['not-a-half-line'], 1);
  db.close();
});

test('older forecasts without stored distributions are marked pinned and left out with frozenOnly', () => {
  const db = fixture({distributions: false});
  put(db, '2026-12-05T12:00:00.000Z', [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('corners_total', 9.5, 1.9, 1.9),
  ]);
  const sources = Object.fromEntries(rowsOf(exportFootballStackingRows(db)).map(row => [row.market, row.probabilitySource]));
  // Goal lines depend only on the stored rho, so they stay frozen.
  assert.deepEqual(sources, {total_goals: 'frozen', corners_total: 'pinned'});
  const strict = exportFootballStackingRows(db, {frozenOnly: true});
  assert.deepEqual(rowsOf(strict).map(row => row.market), ['total_goals']);
  assert.equal(strict.counts['distributions-not-stored'], 1);
  db.close();

  // A goal line priced with today's default rho, because the forecast stored none, is pinned as well.
  const noRho = fixture({rho: null});
  put(noRho, '2026-12-05T12:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  assert.deepEqual(rowsOf(exportFootballStackingRows(noRho)).map(row => row.probabilitySource), ['pinned']);
  assert.equal(rowsOf(exportFootballStackingRows(noRho, {frozenOnly: true})).length, 0);
  noRho.close();
});

test('skips quotes older than the age limit, one-sided ladders, and forecasts made at or after kickoff', () => {
  const stale = fixture();
  put(stale, '2026-12-04T10:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  assert.equal(rowsOf(exportFootballStackingRows(stale)).length, 0);
  assert.equal(exportFootballStackingRows(stale).counts['no-paired-quote'], 1);
  assert.equal(rowsOf(exportFootballStackingRows(stale, {maxQuoteAgeHours: 48})).length, 1);
  stale.close();

  const ladder = fixture();
  put(ladder, '2026-12-05T12:00:00.000Z', [
    {market: 'home_corners_total', selection: '6+', odds: 2.1, line: 5.5, quoteKey: 'hc-6', entityType: 'team', entityKey: 'home'},
  ]);
  assert.equal(exportFootballStackingRows(ladder).counts['no-paired-quote'], 1);
  ladder.close();

  const late = fixture({generatedAt: '2026-12-05T15:00:00.000Z'});
  put(late, '2026-12-05T12:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  assert.equal(exportFootballStackingRows(late).counts['generated-at-or-after-start'], 1);
  late.close();

  // A cutoff later than generation would let quotes the forecast never saw be paired with it.
  const cutoffLater = fixture({generatedAt: '2026-12-05T12:30:00.000Z'});
  put(cutoffLater, '2026-12-05T12:45:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  const rejected = exportFootballStackingRows(cutoffLater);
  assert.deepEqual({rows: rejected.rows.length, reason: rejected.counts['cutoff-after-generation']}, {rows: 0, reason: 1});
  cutoffLater.close();
});

test('a quote counts only once it was written to the database by the cutoff', () => {
  const db = fixture();
  // Captured before the cutoff but written after it, so the forecast could not have had it.
  put(db, '2026-12-05T12:30:00.000Z', pair('total_goals', 2.5, 1.6, 2.3), {snapshot: 'close', importedAt: '2026-12-05T13:10:00.000Z'});
  assert.equal(exportFootballStackingRows(db).counts['not-written-by-cutoff'], 1);
  // An earlier capture written in time is used instead.
  put(db, '2026-12-05T11:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9), {importedAt: '2026-12-05T11:00:05.000Z'});
  const [row] = exportFootballStackingRows(db).rows;
  assert.deepEqual({over: row.over, imported: row.imported, source: row.importedAtSource},
    {over: 1.9, imported: '2026-12-05T11:00:05.000Z', source: 'imported_at'});
  db.close();
});

test('quotes written before the import time was recorded are used only when assumed written at capture', () => {
  const db = fixture({importedAtColumn: false});
  put(db, '2026-12-05T12:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  const strict = exportFootballStackingRows(db);
  assert.deepEqual({rows: strict.rows.length, reason: strict.counts['missing-import-time']}, {rows: 0, reason: 1});
  const [row] = exportFootballStackingRows(db, {assumeImportedAtCapture: true}).rows;
  assert.deepEqual({imported: row.imported, source: row.importedAtSource}, {imported: '2026-12-05T12:00:00.000Z', source: 'captured_at'});
  assert.equal(parseArgs(['--assume-imported-at-capture']).assumeImportedAtCapture, true);
  db.close();
});

test('the quote importer records the database clock as the write time, whatever the capture time', () => {
  const db = fixture();
  const before = Date.now();
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
  const after = Date.now();
  const stored = db.prepare('SELECT DISTINCT imported_at AS importedAt FROM football_market_quotes').all();
  assert.equal(stored.length, 1);
  assert.match(stored[0].importedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const written = Date.parse(stored[0].importedAt);
  assert.ok(written >= before - 1000 && written <= after + 1000, stored[0].importedAt);
  // The importer takes no write time from its caller.
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9),
    importedAt: '2020-01-01T00:00:00.000Z'});
  assert.ok(Date.parse(db.prepare('SELECT MIN(imported_at) AS v FROM football_market_quotes').get().v) >= before - 1000);
  db.close();
});

test('over and under are paired only from the same source and snapshot', () => {
  const db = fixture();
  const capturedAt = '2026-12-05T12:00:00.000Z';
  const [over, under] = pair('total_goals', 2.5, 1.9, 1.9);
  put(db, capturedAt, [over]);
  put(db, capturedAt, [under], {snapshot: 'close'});
  importFootballMarketQuotes(db, {matchId: 'fm_1', source: 'other-feed', capturedAt, quotes: [{...under, quoteKey: 'other-under'}]});
  db.prepare('UPDATE football_market_quotes SET imported_at = captured_at').run();
  const result = exportFootballStackingRows(db);
  assert.deepEqual({rows: result.rows.length, reason: result.counts['no-paired-quote']}, {rows: 0, reason: 1});
  db.close();
});

test('skip records are written only when asked for', () => {
  const db = fixture();
  put(db, '2026-12-05T12:00:00.000Z', [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('total_goals', 3, 2.4, 1.55),
  ]);
  const labels = result => result.rows.map(row => row.skip || row.market).sort();
  assert.deepEqual(labels(exportFootballStackingRows(db)), ['total_goals']);
  assert.deepEqual(labels(exportFootballStackingRows(db, {includeSkips: true})), ['not-a-half-line', 'total_goals']);
  assert.equal(parseArgs(['--include-skips']).includeSkips, true);
  db.close();
});

test('a line with no model probability or no settled count is skipped with the reason', () => {
  const db = fixture();
  put(db, '2026-12-05T12:00:00.000Z', [
    ...pair('goal_kicks_total', 17.5, 1.9, 1.9),
  ]);
  const result = exportFootballStackingRows(db);
  assert.equal(rowsOf(result).length, 0);
  assert.equal(result.counts['no-model-probability'], 1);
  db.close();
});

test('the command line writes JSON lines from a read-only database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-stacking-'));
  const dbPath = path.join(dir, 'app.db');
  const db = fixture();
  put(db, '2026-12-05T12:00:00.000Z', pair('total_goals', 2.5, 1.9, 1.9));
  db.exec(`VACUUM INTO '${dbPath}'`);
  db.close();
  const out = path.join(dir, 'rows.jsonl');
  const errors = [];
  const stderr = {write: text => errors.push(text)};
  assert.equal(main(['--db', dbPath, '--out', out, '--competition', 'Premier League'], {stdout: {write() {}}, stderr}), 0);
  const lines = fs.readFileSync(out, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => line.market), ['total_goals']);
  assert.equal(JSON.parse(errors.at(-1)).rows, 1);
  assert.equal(main(['--db', path.join(dir, 'missing.db')], {stdout: {write() {}}, stderr, env: {}}), 2);
  // An existing output path is refused: the database itself, a hard link to it, or an earlier export.
  const before = fs.readFileSync(dbPath);
  const link = path.join(dir, 'linked.db');
  fs.linkSync(dbPath, link);
  for (const target of [path.join(dir, '.', 'app.db'), link, out]) {
    assert.equal(main(['--db', dbPath, '--out', target], {stdout: {write() {}}, stderr, env: {}}), 2);
  }
  assert.deepEqual(fs.readFileSync(dbPath), before);
  assert.equal(main([], {stdout: {write() {}}, stderr, env: {}}), 2);
  assert.throws(() => parseArgs(['--max-quote-age-hours', '0']), /positive/);
  assert.throws(() => parseArgs(['--db']), /needs a value/);
  fs.rmSync(dir, {recursive: true, force: true});
});

// Runs the real evaluator when Python with numpy is available, so the exported file is proven readable end to end.
test('ml/market_stacking.py reads the export, skip records included', t => {
  const probe = spawnSync('python3', ['-c', 'import numpy'], {encoding: 'utf8'});
  if (probe.status !== 0) { t.skip('python3 with numpy is not available'); return; }
  const db = fixture();
  put(db, '2026-12-05T12:00:00.000Z', [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('total_goals', 3, 2.4, 1.55),
  ]);
  const {rows} = exportFootballStackingRows(db, {includeSkips: true});
  db.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-stacking-eval-'));
  const input = path.join(dir, 'rows.jsonl');
  fs.writeFileSync(input, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const script = path.join(__dirname, '..', 'ml', 'market_stacking.py');
  const run = spawnSync('python3', [script, '--sport', 'football', '--market', 'total_goals', '--input', input], {encoding: 'utf8'});
  fs.rmSync(dir, {recursive: true, force: true});
  assert.equal(run.status, 0, run.stderr);
  const output = JSON.parse(run.stdout);
  assert.equal(output.counts['not-a-half-line'], 1);
  assert.equal(output.counts.eligible, 1);
  assert.deepEqual(output.groups, [{market: 'total_goals', source: 'sportybet', product: 'standalone',
    competition: 'Premier League', modelVersion: '2.0'}]);
});
