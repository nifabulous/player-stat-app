'use strict';

const path = require('node:path');

const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {generatePredictions, settlePredictions, evaluatePredictions} = require('./predictions');
const {settleSelections} = require('./selection-settlement');
const {nextLocalCalendarDate} = require('./prediction-schedule');

function option(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] || fallback : fallback;
}

function gameIdsOption(value) {
  if (!value) return null;
  const ids = value.split(',').map(item => item.trim()).filter(Boolean);
  if (!ids.length || ids.some(id => !/^[A-Za-z0-9._~-]+$/.test(id))) throw new Error('--game-ids must be comma-separated safe game IDs');
  return [...new Set(ids)];
}

function runPredictionCycle(db, {
  sport = 'basketball',
  season = '2026/27',
  horizon = 2,
  model = 'rolling-form',
  now = new Date().toISOString(),
  affectedGameIds = null,
  targetDate = null,
  cycleKey = null,
} = {}) {
  const settled = settlePredictions(db, {now});
  const selectionSettlement = settleSelections(db, {now, sport, season});
  const gradedSelections = selectionSettlement.settled;
  const selectionSettlementSummary = {
    settled: selectionSettlement.settled,
    failedCount: selectionSettlement.failedCount || 0,
    failures: Array.isArray(selectionSettlement.failures) ? selectionSettlement.failures.slice(0, 10) : [],
  };
  const evaluation = evaluatePredictions(db, {sport, season});
  const result = generatePredictions(db, {sport, season, horizon, model, now, affectedGameIds, targetDate, cycleKey});
  return {
    run: result.run,
    predictions: result.predictions.length,
    skippedExisting: Boolean(result.skippedExisting),
    settled,
    gradedSelections,
    selectionSettlement: selectionSettlementSummary,
    evaluation: {
      run: evaluation.run,
      totals: evaluation.totals,
      metrics: {points: evaluation.metrics.points, pra: evaluation.metrics.pra},
    },
  };
}

function main() {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  const sport = option('sport', 'basketball');
  const dbFile = process.env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(dbFile);
  try {
    const season = option('season', readSport(db, sport).meta.season || '2026/27');
    const horizon = Number(option('horizon', '2'));
    const model = option('model', 'rolling-form');
    const now = option('now', new Date().toISOString());
    const affectedGameIds = gameIdsOption(option('game-ids'));
    // The scheduled CLI run should produce the complete next local-day slate.
    // The library function keeps its rolling/default behaviour for callers that
    // intentionally omit targetDate.
    const targetDate = option('date') || nextLocalCalendarDate(now, process.env.PSL_TIMEZONE || 'Africa/Lagos');
    process.stdout.write(`${JSON.stringify(runPredictionCycle(db, {sport, season, horizon, model, now, affectedGameIds, targetDate}))}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Prediction run failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {gameIdsOption, main, runPredictionCycle};
