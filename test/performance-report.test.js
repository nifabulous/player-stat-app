'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {memoByDbVersion} = require('../server/read-cache');
const {loadPerformance, buildReport, readFilters, movement} = require('../server/performance-report');
const {handlePerformanceRequest} = require('../server/performance-route');

let next = 0;
function entry(over = {}) {
  next++;
  return {playerId: `p${next}`, player: `Player ${next}`, game: 'Away at Home', gameId: 'g1', predictionId: `x${next}`,
    scheduledAt: '2026-12-11T00:00:00.000Z', day: '2026-12-11', market: 'points', side: 'over', line: 10.5, odds: 2,
    modelProbability: 0.6, marketProbability: 0.5, result: 'win', product: 'sgm', provider: 'stake', modelVersion: '7',
    expected: 12, actual: 14, generatedAt: '2026-12-10T18:00:00.000Z', capturedAt: '2026-12-10T17:00:00.000Z',
    closing: null, ...over};
}
const report = (entries, filters = {}) => buildReport({entries, evidence: [], evidenceVersion: '7'}, filters, '2026/27');

test('standalone prices never mix with same game or unlabelled prices', () => {
  const entries = [entry({product: 'sgm'}), entry({product: 'unspecified', result: 'loss'}), entry({product: 'standalone'})];
  const mixed = report(entries);
  assert.equal(mixed.applied.price, 'not-standalone');
  assert.equal(mixed.summary.selections, 2);
  assert.equal(report(entries, {price: 'standalone'}).summary.selections, 1);
  assert.equal(report(entries, {price: 'sgm'}).summary.selections, 1);
  assert.deepEqual(mixed.options.prices,
    [{id: 'not-standalone', count: 2}, {id: 'sgm', count: 1}, {id: 'unspecified', count: 1}, {id: 'standalone', count: 1}]);
});

test('profit runs by day, drawdown falls from the best point, and ungraded picks carry no unit', () => {
  const entries = [
    entry({day: '2026-12-11', odds: 3}),
    entry({day: '2026-12-12', result: 'loss', gameId: 'g2'}),
    entry({day: '2026-12-12', result: 'loss', gameId: 'g3'}),
    entry({day: '2026-12-12', result: 'push', gameId: 'g3'}),
    entry({day: '2026-12-13', result: 'void'}),
    entry({day: '2026-12-13', result: 'pending'}),
    entry({day: '2026-12-13', result: 'win', gameId: 'g4'}),
  ];
  const out = report(entries);
  assert.deepEqual(out.byDay.map(row => [row.day, row.units, row.profit, row.cumulative, row.drawdown]), [
    ['2026-12-11', 1, 2, 2, 0],
    ['2026-12-12', 3, -2, 0, 2],
    ['2026-12-13', 1, 1, 1, 1],
  ]);
  assert.equal(out.summary.units, 5);
  assert.equal(out.summary.voids, 1);
  assert.equal(out.summary.pending, 1);
  assert.equal(out.summary.profit, 1);
  assert.equal(out.summary.roi, 0.2);
  assert.equal(out.summary.maxDrawdown, 2);
  assert.ok(out.summary.roiError > 0);
  assert.equal(report([entry()]).summary.roiError, null, 'one game cannot measure the spread');
});

test('probability bands keep their lower edge and score the bookmaker on the same picks', () => {
  const entries = [
    entry({modelProbability: 0.6, marketProbability: 0.5}),
    entry({modelProbability: 0.69, marketProbability: 0.55, result: 'loss'}),
    entry({modelProbability: 0.7, marketProbability: null}),
    entry({modelProbability: 1, marketProbability: 0.8}),
    entry({modelProbability: 0.65, result: 'push'}),
  ];
  const out = report(entries);
  assert.deepEqual(out.bands.map(band => [band.low, band.count, band.observed, band.priced, band.bookmakerObserved]),
    [[0.6, 2, 0.5, 2, 0.5], [0.7, 1, 1, 0, null], [0.9, 1, 1, 1, 1]],
    'the model is judged on every settled pick and the bookmaker on the ones it priced');
  assert.equal(report(entries, {band: '0.7'}).selections.total, 1, 'the list matches the band it was opened from');
  assert.equal(out.scores.count, 3, 'the pick without a margin free price is scored for neither side');
  assert.ok(Math.abs(out.scores.model.brier - (0.16 + 0.4761 + 0) / 3) < 1e-4);
  assert.ok(Math.abs(out.scores.bookmaker.brier - (0.25 + 0.3025 + 0.04) / 3) < 1e-4);
});

test('whole-number lines count toward returns but not toward calibration or scores', () => {
  const entries = [entry({line: 10, result: 'win'}), entry({line: 10, result: 'push'}), entry({line: 10.5, result: 'loss'})];
  const out = report(entries);
  assert.equal(out.summary.units, 3);
  assert.deepEqual(out.bands.map(band => [band.count, band.observed]), [[1, 0]]);
  assert.equal(out.scores.count, 1);
  assert.equal(report(entries, {band: '0.6'}).selections.total, 1);
});

test('filters narrow the totals, drill-down keys narrow only the selection list', () => {
  const entries = [
    entry({market: 'points', side: 'over'}),
    entry({market: 'assists', side: 'under', day: '2026-12-12', result: 'loss', modelProbability: 0.8}),
    entry({market: 'assists', side: 'over', day: '2026-12-13', modelVersion: '6', provider: 'other'}),
  ];
  assert.equal(report(entries, {market: 'assists'}).summary.selections, 2);
  assert.equal(report(entries, {side: 'under'}).summary.selections, 1);
  assert.equal(report(entries, {model: '6'}).summary.selections, 1);
  assert.equal(report(entries, {provider: 'other'}).summary.selections, 1);
  assert.equal(report(entries, {from: '2026-12-12', to: '2026-12-12'}).summary.selections, 1);
  const drilled = report(entries, {day: '2026-12-12'});
  assert.equal(drilled.summary.selections, 3);
  assert.equal(drilled.selections.total, 1);
  assert.equal(report(entries, {band: '0.8'}).selections.total, 1);
  assert.deepEqual(report(entries).options.models, ['7', '6']);
  assert.deepEqual(report(entries).markets.map(row => [row.market, row.over.units, row.under.units]),
    [['assists', 1, 1], ['points', 1, 0]]);
});

test('the list is capped and the error of the projection uses graded picks only', () => {
  const entries = Array.from({length: 130}, () => entry({expected: 10, actual: 13}));
  entries.push(entry({expected: 10, actual: 0, result: 'void'}), entry({expected: null}));
  const out = report(entries);
  assert.equal(out.selections.total, 132);
  assert.equal(out.selections.rows.length, 100);
  assert.deepEqual(out.projection, [{market: 'points', count: 130, bias: 3, meanError: 3}]);
});

test('closing movement counts only a later price captured before tip-off', () => {
  const pick = {capturedAt: '2026-12-10T17:00:00.000Z', scheduledAt: '2026-12-11T00:00:00.000Z', side: 'over', line: 10.5,
    marketProbability: 0.5, product: 'sgm'};
  const row = (capturedAt, line = 10.5, overOdds = 1.9, underOdds = 1.9) =>
    ({capturedAt, importedAt: capturedAt, line, overOdds, underOdds, product: 'sgm'});
  const better = row('2026-12-10T20:00:00.000Z', 10.5, 1.5, 2.6);
  assert.equal(movement(pick, [{...better, product: 'standalone'}]), null, 'price types never mix');
  assert.equal(movement({...pick, product: 'unspecified'}, [{...better, product: 'unspecified'}]), null,
    'an unlabelled price cannot be matched to its type');
  assert.equal(movement(pick, [{...row('2026-12-10T20:00:00.000Z', 10.5, 1.5, 2.6), importedAt: '2026-12-11T03:00:00.000Z'}]), null,
    'a price imported after tip-off is not used, whatever capture time it claims');
  assert.equal(movement(pick, [row('2026-12-10T17:00:00.000Z')]), null);
  assert.equal(movement(pick, [row('2026-12-11T00:00:00.000Z', 10.5, 1.5, 2.6)]), null, 'a price at tip-off is not used');
  assert.equal(movement(pick, [row('2026-12-10T20:00:00.000Z', 10.5, 1.5, 2.6)]), 'toward');
  assert.equal(movement(pick, [row('2026-12-10T20:00:00.000Z', 10.5, 2.6, 1.5)]), 'away');
  assert.equal(movement(pick, [row('2026-12-10T20:00:00.000Z')]), 'unchanged');
  assert.equal(movement(pick, [row('2026-12-10T20:00:00.000Z', 11.5)]), 'toward',
    'a line that rose from 10.5 to 11.5 says the market now expects more, which agrees with the over taken');
  assert.equal(movement({...pick, side: 'under'}, [row('2026-12-10T20:00:00.000Z', 11.5)]), 'away');
});

test('parameters are checked before they are used', () => {
  assert.deepEqual(readFilters(new URLSearchParams('side=over&band=0.6&from=2026-12-11')),
    {filters: {price: 'not-standalone', side: 'over', band: '0.6', from: '2026-12-11'}});
  for (const bad of ['side=both', 'band=2', 'from=11-12-2026', 'price=all', 'market=a%20b', 'model=v7',
    'from=2026-02-31', 'day=2026-13-01', 'from=2026-12-12&to=2026-12-11']) {
    assert.match(readFilters(new URLSearchParams(bad)).error, /is invalid/, bad);
  }
});

test('the endpoint reads frozen selections from the real schema', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec(`INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('h', 'basketball', 'NBA', 'Home', 1), ('a', 'basketball', 'NBA', 'Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('player', 'basketball', 'Test Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('game', 'basketball', 'NBA', '2026/27', '2026-12-10T23:30:00.000Z', 'final', 'h', 'a', 'fixture', '2026-12-10T00:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1,
        '2026-12-10T18:00:00.000Z', '2026-12-10T18:00:00.000Z', 'succeeded', '{}');`);
  const snapshot = {recommendedMarkets: [{market: 'points', side: 'over', line: 10.5, odds: 2, modelProbability: 0.6}],
    markets: {points: {line: 10.5, capturedAt: '2026-12-10T17:00:00.000Z', provider: 'stake', estimate: 12.5,
      sourceUrl: 'https://example.test/game/sgm', over: {odds: 2}, under: {odds: 1.8}}}};
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json,
      minutes_json, production_json, probabilities_json, actual_json)
    VALUES ('prediction', 'run', 'game', 'player', '2026-12-10T18:00:00.000Z', '2026-12-10T18:00:00.000Z', ?, '{}', '{}', '{}', ?)`)
    .run(JSON.stringify(snapshot), JSON.stringify({points: 15}));
  const capture = db.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, scope, market, line,
      over_odds, under_odds, source_url, payload_json, imported_at)
    VALUES (?, 'stake', ?, 'game', 'player', 'player', 'points', 10.5, ?, ?, 'https://example.test/game/sgm', ?, ?)`);
  // An older price moved away, the newest same game price moved toward, and a newer standalone price must not count.
  capture.run('older', '2026-12-10T20:00:00.000Z', 2.6, 1.5, '{}', '2026-12-10T20:00:00.000Z');
  capture.run('later', '2026-12-10T22:00:00.000Z', 1.5, 2.6, '{}', '2026-12-10T22:00:00.000Z');
  capture.run('single', '2026-12-10T23:00:00.000Z', 2.6, 1.5, '{"product":"standalone"}', '2026-12-10T23:00:00.000Z');

  const [loaded] = loadPerformance(db, '2026/27').entries;
  assert.deepEqual([loaded.day, loaded.player, loaded.game, loaded.modelVersion, loaded.product, loaded.expected, loaded.actual, loaded.closing],
    ['2026-12-11', 'Test Player', 'Away at Home', '7', 'sgm', 12.5, 15, 'toward'], 'the day is the Lagos date');

  const call = query => {
    const sent = [];
    const handled = handlePerformanceRequest({db, memoByDbVersion, url: new URL(query, 'http://localhost'),
      send: (status, body) => sent.push({status, body})});
    return {handled, ...sent[0]};
  };
  assert.equal(call('/api/predictions/ledger').handled, false);
  assert.equal(call('/api/performance/report?sport=football').status, 400);
  assert.equal(call('/api/performance/report?season=2026').status, 400);
  assert.equal(call('/api/performance/report?side=x').status, 400);
  const ok = call('/api/performance/report');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.summary.profit, 1);
  assert.equal(ok.body.closing.toward, 1, 'the same line closed at a shorter over price');
  // Over 2.0 and under 1.8 carry the margin. Without it the bookmaker gives the over 1.8 / 3.8.
  assert.equal(ok.body.scores.count, 1);
  assert.ok(Math.abs(ok.body.scores.bookmaker.brier - (1.8 / 3.8 - 1) ** 2) < 1e-4);
  assert.equal(ok.body.selections.rows[0].marketProbability, 0.4737);
  assert.equal(ok.body.selections.rows[0].player, 'Test Player');
  assert.equal(ok.body.evidenceVersion, undefined);
  assert.ok(Array.isArray(ok.body.evidence.rows));
});
