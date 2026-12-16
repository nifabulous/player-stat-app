'use strict';

const {finite, round} = require('./prediction-core');

const CALIBRATION_METRICS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function quantile(values, probability) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * probability;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function played(actual) {
  return Boolean(actual) && actual.played !== false && actual.status !== 'did-not-play';
}

function forecastEstimate(row, key) {
  const forecast = row.forecast || {};
  const value = key === 'minutes' ? forecast.minutes : forecast.production?.[key];
  // Measure residuals against rawEstimate so prior calibration adjustments do
  // not feed back into subsequent residual means across prediction runs.
  return finite(value?.rawEstimate) ?? finite(value?.estimate);
}

function buildResidualCalibrationFromRows(rows, {before = null, minSamples = 50, window = 5000} = {}) {
  const cutoff = before ? Date.parse(before) : Infinity;
  const byMetric = new Map(CALIBRATION_METRICS.map(key => [key, []]));
  const deduped = new Map();
  for (const row of rows || []) {
    const gameTime = Date.parse(row.scheduledAt || '');
    const recordedTime = Date.parse(row.actualRecordedAt || '');
    if (Number.isFinite(cutoff) && (!Number.isFinite(gameTime) || !Number.isFinite(recordedTime) || gameTime >= cutoff || recordedTime > cutoff)) continue;
    if (!played(row.actual)) continue;
    const key = `${row.playerId || ''}:${row.gameId || ''}`;
    const current = deduped.get(key);
    const rowCutoff = Date.parse(row.cutoffAt || '') || -Infinity;
    const currentCutoff = Date.parse(current?.cutoffAt || '') || -Infinity;
    if (!current || rowCutoff > currentCutoff) deduped.set(key, row);
  }
  for (const row of deduped.values()) {
    for (const key of CALIBRATION_METRICS) {
      const estimate = forecastEstimate(row, key);
      const actual = finite(row.actual?.[key]);
      if (estimate === null || actual === null) continue;
      byMetric.get(key).push({residual: actual - estimate, absolute: Math.abs(actual - estimate), scheduledAt: row.scheduledAt || ''});
    }
  }
  const metrics = {};
  for (const key of CALIBRATION_METRICS) {
    const values = byMetric.get(key).sort((a, b) => String(b.scheduledAt).localeCompare(String(a.scheduledAt))).slice(0, window);
    const residuals = values.map(value => value.residual);
    const absolute = values.map(value => value.absolute);
    const band80HalfWidth = quantile(absolute, 0.8);
    const residualMean = residuals.length ? mean(residuals) : null;
    const residualRmse = residuals.length ? Math.sqrt(residuals.reduce((sum, value) => sum + value ** 2, 0) / residuals.length) : null;
    metrics[key] = {
      samples: values.length,
      ready: values.length >= minSamples,
      // Positive residuals mean the player beat the forecast on average. This
      // is diagnostic until the metric has enough point-in-time observations.
      residualMean: round(residualMean, 4),
      residualRmse: round(residualRmse),
      band80HalfWidth: round(band80HalfWidth),
      // Existing forecast deviations are standard-deviation-like. This floor
      // translates the empirical 80th absolute residual into that scale.
      deviationFloor: round(band80HalfWidth === null ? null : band80HalfWidth / 1.25),
    };
  }
  const readyMetrics = CALIBRATION_METRICS.filter(key => metrics[key].ready).length;
  return {
    source: 'point-in-time settled residuals',
    asOf: before,
    minSamples,
    window,
    ready: readyMetrics > 0,
    readyMetrics,
    metrics,
  };
}

function versionRank(version) {
  const match = String(version ?? '').match(/\d+/);
  return match ? Number(match[0]) : -Infinity;
}

// Forecasts from incompatible model versions must never be pooled into one
// residual distribution. Prefer the newest version that has enough settled
// samples; if none is ready, return the newest version as an explicitly
// unready snapshot so callers keep the calibration disabled.
function buildVersionedResidualCalibrationFromRows(rows, options = {}) {
  const groups = new Map();
  for (const row of rows || []) {
    const version = row.modelVersion === null || row.modelVersion === undefined || row.modelVersion === ''
      ? '__unversioned__' : String(row.modelVersion);
    if (!groups.has(version)) groups.set(version, []);
    groups.get(version).push(row);
  }
  if (!groups.size) return buildResidualCalibrationFromRows([], options);
  const candidates = [...groups.entries()]
    .map(([version, versionRows]) => ({version, calibration: buildResidualCalibrationFromRows(versionRows, options)}))
    .sort((left, right) => versionRank(right.version) - versionRank(left.version));
  const selected = candidates.find(candidate => candidate.calibration.ready) || candidates[0];
  return {
    ...selected.calibration,
    sourceModelVersion: selected.version === '__unversioned__' ? null : selected.version,
    versionsConsidered: candidates.map(candidate => ({version: candidate.version === '__unversioned__' ? null : candidate.version, ready: candidate.calibration.ready, readyMetrics: candidate.calibration.readyMetrics})),
  };
}

function buildResidualCalibration(db, {
  sport = 'basketball', season = '2026/27', modelName = 'rolling-form', before,
  minSamples = 50, window = 5000,
} = {}) {
  if (!before) return buildResidualCalibrationFromRows([], {before, minSamples, window});
  const rows = db.prepare(`SELECT pp.player_id AS playerId, pp.game_id AS gameId,
      pr.model_version AS modelVersion,
      g.scheduled_at AS scheduledAt, pp.cutoff_at AS cutoffAt, pp.actual_recorded_at AS actualRecordedAt,
      pp.minutes_json AS minutesJson, pp.production_json AS productionJson, pp.actual_json AS actualJson
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    WHERE pr.sport = ? AND pr.season = ? AND pr.model_name = ?
      AND pp.actual_json IS NOT NULL AND pp.actual_recorded_at IS NOT NULL
      AND pp.excluded_reason IS NULL AND g.status = 'final'
      AND g.scheduled_at < ? AND pp.actual_recorded_at <= ?
    ORDER BY g.scheduled_at DESC, pp.id DESC LIMIT ?`).all(sport, season, modelName, before, before, window * CALIBRATION_METRICS.length);
  return buildVersionedResidualCalibrationFromRows(rows.map(row => ({
    playerId: row.playerId,
    gameId: row.gameId,
    modelVersion: row.modelVersion,
    scheduledAt: row.scheduledAt,
    cutoffAt: row.cutoffAt,
    actualRecordedAt: row.actualRecordedAt,
    forecast: {minutes: parseJson(row.minutesJson), production: parseJson(row.productionJson)},
    actual: parseJson(row.actualJson, null),
  })), {before, minSamples, window});
}

module.exports = {
  CALIBRATION_METRICS,
  buildResidualCalibration,
  buildResidualCalibrationFromRows,
  buildVersionedResidualCalibrationFromRows,
};

