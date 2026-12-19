'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {openDb} = require('../server/db');
const {importFootballMarketQuotes} = require('../server/football-market-quotes');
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

function fixture({generatedAt = CUTOFF, distributions = true, rho = -0.1, resultObservedAt = '2026-12-05T17:05:00.000Z'} = {}) {
  const db = openDb(':memory:');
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

test('pairs each line with the latest two-sided quote the forecast could see, priced from the stored forecast', () => {
  const db = fixture();
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', snapshot: 'pre_close', quotes: [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('home_corners_total', 5.5, 1.85, 1.95, 'home'),
    ...pair('total_goals', 3, 2.4, 1.55),
  ]});
  // Captured after the cutoff, so the forecast could not have seen it.
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T14:30:00.000Z', snapshot: 'close', quotes: [
    ...pair('total_goals', 2.5, 1.6, 2.3),
    ...pair('cards_total', 4.5, 1.9, 1.9),
  ]});

  const result = exportFootballStackingRows(db, {now: '2026-12-19T09:00:00.000Z'});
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

  const corners = rows.find(row => row.market === 'home_corners_total');
  assert.deepEqual({entity: corners.entity, actual: corners.actual}, {entity: 'ft_home', actual: 6});
  // Team statistics have no arrival time, so their lines count as known only from the export.
  assert.deepEqual({settled: corners.settled, source: corners.settledAtSource}, {settled: '2026-12-19T09:00:00.000Z', source: 'export-time'});
  assert.equal(result.counts['not-a-half-line'], 1);
  db.close();
});

test('older forecasts without stored distributions are marked pinned and left out with frozenOnly', () => {
  const db = fixture({distributions: false});
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('corners_total', 9.5, 1.9, 1.9),
  ]});
  const sources = Object.fromEntries(rowsOf(exportFootballStackingRows(db)).map(row => [row.market, row.probabilitySource]));
  // Goal lines depend only on the stored rho, so they stay frozen.
  assert.deepEqual(sources, {total_goals: 'frozen', corners_total: 'pinned'});
  const strict = exportFootballStackingRows(db, {frozenOnly: true});
  assert.deepEqual(rowsOf(strict).map(row => row.market), ['total_goals']);
  assert.equal(strict.counts['distributions-not-stored'], 1);
  db.close();

  // A goal line priced with today's default rho, because the forecast stored none, is pinned as well.
  const noRho = fixture({rho: null});
  importFootballMarketQuotes(noRho, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
  assert.deepEqual(rowsOf(exportFootballStackingRows(noRho)).map(row => row.probabilitySource), ['pinned']);
  assert.equal(rowsOf(exportFootballStackingRows(noRho, {frozenOnly: true})).length, 0);
  noRho.close();
});

test('skips quotes older than the age limit, one-sided ladders, and forecasts made at or after kickoff', () => {
  const stale = fixture();
  importFootballMarketQuotes(stale, {matchId: 'fm_1', capturedAt: '2026-12-04T10:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
  assert.equal(rowsOf(exportFootballStackingRows(stale)).length, 0);
  assert.equal(exportFootballStackingRows(stale).counts['no-paired-quote'], 1);
  assert.equal(rowsOf(exportFootballStackingRows(stale, {maxQuoteAgeHours: 48})).length, 1);
  stale.close();

  const ladder = fixture();
  importFootballMarketQuotes(ladder, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    {market: 'home_corners_total', selection: '6+', odds: 2.1, line: 5.5, quoteKey: 'hc-6', entityType: 'team', entityKey: 'home'},
  ]});
  assert.equal(exportFootballStackingRows(ladder).counts['no-paired-quote'], 1);
  ladder.close();

  const late = fixture({generatedAt: '2026-12-05T15:00:00.000Z'});
  importFootballMarketQuotes(late, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
  assert.equal(exportFootballStackingRows(late).counts['generated-at-or-after-start'], 1);
  late.close();

  // A cutoff later than generation would let quotes the forecast never saw be paired with it.
  const cutoffLater = fixture({generatedAt: '2026-12-05T12:30:00.000Z'});
  importFootballMarketQuotes(cutoffLater, {matchId: 'fm_1', capturedAt: '2026-12-05T12:45:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
  const rejected = exportFootballStackingRows(cutoffLater);
  assert.deepEqual({rows: rejected.rows.length, reason: rejected.counts['cutoff-after-generation']}, {rows: 0, reason: 1});
  cutoffLater.close();
});

test('skip records are written only when asked for', () => {
  const db = fixture();
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('total_goals', 3, 2.4, 1.55),
  ]});
  const labels = result => result.rows.map(row => row.skip || row.market).sort();
  assert.deepEqual(labels(exportFootballStackingRows(db)), ['total_goals']);
  assert.deepEqual(labels(exportFootballStackingRows(db, {includeSkips: true})), ['not-a-half-line', 'total_goals']);
  assert.equal(parseArgs(['--include-skips']).includeSkips, true);
  db.close();
});

test('a line with no model probability or no settled count is skipped with the reason', () => {
  const db = fixture();
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    ...pair('goal_kicks_total', 17.5, 1.9, 1.9),
  ]});
  const result = exportFootballStackingRows(db);
  assert.equal(rowsOf(result).length, 0);
  assert.equal(result.counts['no-model-probability'], 1);
  db.close();
});

test('the command line writes JSON lines from a read-only database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'football-stacking-'));
  const dbPath = path.join(dir, 'app.db');
  const db = fixture();
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: pair('total_goals', 2.5, 1.9, 1.9)});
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
  importFootballMarketQuotes(db, {matchId: 'fm_1', capturedAt: '2026-12-05T12:00:00.000Z', quotes: [
    ...pair('total_goals', 2.5, 1.9, 1.9),
    ...pair('total_goals', 3, 2.4, 1.55),
  ]});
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
