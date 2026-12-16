'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {evaluatePredictions, attachRangeBases} = require('./predictions');
const {getPredictionTrainingReadiness} = require('./prediction-training');

const METRICS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];
const CALIBRATION_CORE_METRICS = ['points', 'rebounds', 'assists', 'pra'];
const CALIBRATION_MINIMUM_SAMPLES = 50;

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function number(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}

function round(value) {
  const parsed = number(value);
  return parsed === null ? null : Math.round(parsed * 100) / 100;
}

function actualPlayed(actual) {
  return Boolean(actual) && actual.played !== false && actual.status !== 'did-not-play';
}

// Recent settled outcomes for one run, or for every run of the champion model version.
// Across runs, a player-game forecast more than once counts once (its latest cutoff).
function recentRows(db, {runId = null, sport, season, modelName, modelVersion, limit}) {
  if (runId) {
    return db.prepare(`SELECT pp.minutes_json AS minutesJson, pp.production_json AS productionJson, pp.actual_json AS actualJson,
        pp.feature_snapshot_json AS featureSnapshotJson,
        json_extract(pp.feature_snapshot_json, '$.recent') AS recentJson
      FROM player_predictions pp
      JOIN games g ON g.id = pp.game_id
      WHERE pp.run_id = ? AND pp.actual_json IS NOT NULL AND pp.excluded_reason IS NULL
      ORDER BY g.scheduled_at DESC, pp.id DESC LIMIT ?`).all(runId, limit);
  }
  return db.prepare(`SELECT minutesJson, productionJson, actualJson, featureSnapshotJson, recentJson FROM (
      SELECT pp.minutes_json AS minutesJson, pp.production_json AS productionJson, pp.actual_json AS actualJson,
        pp.feature_snapshot_json AS featureSnapshotJson,
        json_extract(pp.feature_snapshot_json, '$.recent') AS recentJson, g.scheduled_at AS scheduledAt, pp.id AS id,
        ROW_NUMBER() OVER (PARTITION BY pp.player_id, pp.game_id ORDER BY pp.cutoff_at DESC, pp.generated_at DESC, pp.id DESC) AS rn
      FROM player_predictions pp
      JOIN prediction_runs pr ON pr.id = pp.run_id
      JOIN games g ON g.id = pp.game_id
      WHERE pr.sport = ? AND pr.season = ? AND pr.model_name = ? AND pr.model_version = ? AND pp.actual_json IS NOT NULL AND pp.excluded_reason IS NULL)
    WHERE rn = 1 ORDER BY scheduledAt DESC, id DESC LIMIT ?`).all(sport, season, modelName, modelVersion, limit);
}

function recentMetrics(db, {runId = null, sport = null, season = null, modelName = null, modelVersion = null, limit = 10} = {}) {
  if (!runId && !modelVersion) return {window: limit, predictions: 0, metrics: Object.fromEntries(METRICS.map(key => [key, {count: 0, mae: null, rmse: null, bias: null, intervalCoverage: null}]))};
  const rows = recentRows(db, {runId, sport, season, modelName, modelVersion, limit}).map(row => ({
    forecast: {
      minutes: parseJson(row.minutesJson, {}),
      ...parseJson(row.productionJson, {}),
    },
    actual: parseJson(row.actualJson, null),
    recent: parseJson(row.recentJson, []),
    snapshot: parseJson(row.featureSnapshotJson, {}),
  }));
  // Score the 80% range the page shows (small-sample corrected), not the narrower range stored with the forecast.
  rows.forEach(row => attachRangeBases(row.forecast.minutes, row.forecast, row.recent, row.snapshot.intervalCalibration));
  const metrics = Object.fromEntries(METRICS.map(key => {
    const values = rows.map(row => {
      if (!actualPlayed(row.actual)) return null;
      const estimate = number(row.forecast[key]?.estimate);
      const observed = number(row.actual?.[key]);
      if (estimate === null || observed === null) return null;
      const signed = observed - estimate;
      const shown = row.forecast[key]?.bands?.band80 || row.forecast[key];
      const lower = number(shown?.lower);
      const upper = number(shown?.upper);
      return {
        absolute: Math.abs(signed), squared: signed ** 2, signed,
        inside: lower === null || upper === null ? null : observed >= lower && observed <= upper,
      };
    }).filter(Boolean);
    const interval = values.filter(value => value.inside !== null);
    return [key, {
      count: values.length,
      mae: values.length ? round(values.reduce((sum, value) => sum + value.absolute, 0) / values.length) : null,
      rmse: values.length ? round(Math.sqrt(values.reduce((sum, value) => sum + value.squared, 0) / values.length)) : null,
      bias: values.length ? round(values.reduce((sum, value) => sum + value.signed, 0) / values.length) : null,
      intervalCoverage: interval.length ? round(interval.filter(value => value.inside).length / interval.length) : null,
    }];
  }));
  return {window: limit, predictions: rows.length, metrics};
}

function runTotals(totals) {
  return {
    predictions: totals.predictions,
    settled: totals.settled,
    played: totals.played,
    didNotPlay: totals.didNotPlay,
    unsettled: totals.unsettled,
    coverage: totals.coverage,
  };
}

function calibrationWarmup(evaluation, {minimumSamples = CALIBRATION_MINIMUM_SAMPLES} = {}) {
  const minimum = Number.isSafeInteger(Number(minimumSamples)) && Number(minimumSamples) > 0 ? Number(minimumSamples) : CALIBRATION_MINIMUM_SAMPLES;
  const metrics = Object.fromEntries(METRICS.map(key => {
    const samples = Number(evaluation?.metrics?.[key]?.count || 0);
    return [key, {samples, minimumSamples: minimum, progress: Math.min(1, samples / minimum), ready: samples >= minimum}];
  }));
  const core = CALIBRATION_CORE_METRICS.map(key => metrics[key]);
  const readyCore = core.filter(metric => metric.ready).length;
  return {
    minimumSamples: minimum,
    coreMetrics: CALIBRATION_CORE_METRICS,
    readyMetrics: readyCore,
    requiredMetrics: core.length,
    progress: core.length ? Math.min(...core.map(metric => metric.progress)) : 0,
    ready: core.length > 0 && readyCore === core.length,
    metrics,
    marketSamples: Number(evaluation?.marketCalibration?.count || 0),
  };
}

function readChallengerReport({season, reportPath} = {}) {
  const resolvedPath = reportPath || path.join(__dirname, '..', 'data', 'models', `challenger-${String(season).replace('/', '-')}.json`);
  try {
    const report = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    if (!report || typeof report !== 'object' || !report.model) return null;
    return {
      model: {name: report.model.name || null, version: report.model.version || null},
      rows: number(report.rows),
      readyForTraining: Boolean(report.ready_for_training),
      trainingGate: report.training_gate || null,
      split: report.split || null,
      folds: Array.isArray(report.folds) ? report.folds : [],
      bootstrap: report.bootstrap || {},
      leakageChecks: report.leakage_checks || null,
      promotion: {
        eligible: Boolean(report.promotion?.eligible),
        reasons: Array.isArray(report.promotion?.reasons) ? report.promotion.reasons : [],
      },
      metrics: report.metrics || {},
    };
  } catch {
    return null;
  }
}

function getPredictionModelHealth(db, {
  sport = 'basketball',
  season = '2026/27',
  runId = null,
  challengerReportPath = null,
  recentWindow = 10,
} = {}) {
  const readiness = getPredictionTrainingReadiness(db, {sport, season, runId});
  const latest = evaluatePredictions(db, {sport, season, runId, scope: 'run'});
  const challenger = readChallengerReport({season, reportPath: challengerReportPath});
  let calibrationWarmupReport = calibrationWarmup(latest);
  const reasons = [];
  if (!latest.run) {
    reasons.push('No prediction run exists for this season.');
    return {sport, season, status: 'waiting', generatedAt: null, reasons, champion: null, challenger, readiness, calibrationWarmup: calibrationWarmupReport,
      settlement: {currentRun: null, latestRun: null, historicalTrainingRows: readiness.settledRows || 0}};
  }
  // Without an explicit run, health judges the champion model version on every outcome it has settled,
  // so a fresh morning run with nothing settled yet does not reset the status to waiting.
  const championScope = {modelName: latest.run.modelName, modelVersion: latest.run.modelVersion};
  const evaluation = runId
    ? latest
    : {...evaluatePredictions(db, {sport, season, scope: 'season', modelVersion: championScope.modelVersion}), run: latest.run};
  // The production interval calibration pools point-in-time settled rows
  // across the champion season, so readiness must use the same population.
  // An explicit run request remains intentionally run-scoped for debugging.
  calibrationWarmupReport = calibrationWarmup(evaluation);
  const recent = runId
    ? recentMetrics(db, {runId: latest.run.id, limit: recentWindow})
    : recentMetrics(db, {sport, season, ...championScope, limit: recentWindow});
  if (!evaluation.totals.settled) reasons.push('Waiting for settled player-game outcomes.');
  if (readiness.quality.duplicatePredictionIds || readiness.quality.cutoffViolations) {
    reasons.push('Training data quality checks are failing.');
  }
  for (const key of METRICS) {
    const metric = evaluation.metrics[key];
    if (!metric?.count) continue;
    const rangeHit = metric.coverage?.band80 ?? metric.intervalCoverage;
    if (rangeHit !== null && rangeHit !== undefined && rangeHit < 0.7) reasons.push(`${key} 80% range hit rate is below 70%.`);
    if (metric.bias !== null && Math.abs(metric.bias) > 4) reasons.push(`${key} bias is greater than 4 units.`);
  }
  const personalFoulCount = evaluation.metrics.personalFouls?.count || 0;
  if (personalFoulCount > 0 && personalFoulCount < 30) {
    reasons.push('personalFouls has sparse played-row evidence; treat foul props as exploratory until the sample grows.');
  }
  if (challenger && !challenger.promotion.eligible) reasons.push('Challenger is retained as a comparison only; promotion gates are not passed.');
  const status = readiness.quality.duplicatePredictionIds || readiness.quality.cutoffViolations
    ? 'blocked'
    : !evaluation.totals.settled
      ? 'waiting'
      : reasons.length ? 'watch' : 'healthy';
  return {
    sport,
    season,
    status,
    generatedAt: evaluation.run.generatedAt,
    reasons,
    champion: {
      model: {name: evaluation.run.modelName, version: evaluation.run.modelVersion},
      run: evaluation.run,
      totals: evaluation.totals,
      metrics: evaluation.metrics,
      calibration: evaluation.calibration,
      recent,
    },
    challenger,
    calibrationWarmup: calibrationWarmupReport,
    readiness,
    settlement: {
      currentRun: runTotals(latest.totals),
      latestRun: runTotals(latest.totals),
      champion: runTotals(evaluation.totals),
      historicalTrainingRows: readiness.settledRows || 0,
    },
  };
}

module.exports = {calibrationWarmup, getPredictionModelHealth, recentMetrics, readChallengerReport};
