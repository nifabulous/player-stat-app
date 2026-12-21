'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TRAINING_SCHEMA_VERSION = 4;
const TRAINING_STAT_KEYS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'turnovers', 'blocks', 'pointsRebounds', 'pointsAssists', 'pra', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls'];
const TRAINING_PRODUCTION_KEYS = TRAINING_STAT_KEYS.filter(key => key !== 'minutes');
const REQUIRED_TRAINING_STAT_KEYS = ['minutes', 'points', 'rebounds', 'assists', 'threes', 'pra'];

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function predictionOutcomeKey(row) {
  return [row.modelName, row.modelVersion, row.playerId, row.gameId].map(value => String(value ?? '')).join(':');
}

function isLaterForecast(candidate, current) {
  const candidateCutoff = Date.parse(candidate.cutoffAt || '') || -Infinity;
  const currentCutoff = Date.parse(current.cutoffAt || '') || -Infinity;
  if (candidateCutoff !== currentCutoff) return candidateCutoff > currentCutoff;
  const candidateGenerated = Date.parse(candidate.generatedAt || '') || -Infinity;
  const currentGenerated = Date.parse(current.generatedAt || '') || -Infinity;
  if (candidateGenerated !== currentGenerated) return candidateGenerated > currentGenerated;
  return String(candidate.predictionId || '') > String(current.predictionId || '');
}

// Model versions are increasing integers ('1', '2', '3', '4'). A newer version is the champion the challenger must beat.
function compareModelVersion(left, right) {
  const a = Number(left), b = Number(right);
  if (Number.isFinite(a) && Number.isFinite(b) && a !== b) return a - b;
  return String(left ?? '').localeCompare(String(right ?? ''), 'en', {numeric: true});
}

// outcomesOnly leaves out the forecast and feature JSON, which is most of each row, for callers that only count outcomes.
function loadPredictionTrainingRows(db, {sport = 'basketball', season = '2026/27', runId = null, outcomesOnly = false} = {}) {
  const clauses = ['pp.actual_json IS NOT NULL', 'pp.excluded_reason IS NULL', 'pr.sport = ?', 'pr.season = ?'];
  const params = [sport, season];
  if (runId) {
    clauses.push('pp.run_id = ?');
    params.push(runId);
  }
  const rows = db.prepare(`SELECT pp.id AS predictionId, pp.run_id AS runId, pp.game_id AS gameId,
      pp.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS playerName, g.sport, g.league, g.season,
      g.scheduled_at AS scheduledAt, pp.generated_at AS generatedAt, pp.cutoff_at AS cutoffAt,
      pr.model_name AS modelName, pr.model_version AS modelVersion,
      ${outcomesOnly ? '' : `pp.feature_snapshot_json AS featureSnapshotJson, pp.minutes_json AS minutesJson,
      pp.production_json AS productionJson, pp.probabilities_json AS probabilitiesJson,`}
      pp.actual_json AS actualJson, pp.actual_recorded_at AS actualRecordedAt
    FROM player_predictions pp
    JOIN prediction_runs pr ON pr.id = pp.run_id
    JOIN games g ON g.id = pp.game_id
    JOIN canonical_players p ON p.id = pp.player_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY pp.actual_recorded_at ASC, g.scheduled_at ASC, COALESCE(p.preferred_name, p.display_name) ASC, pp.id ASC`).all(...params);
  const settledRows = rows.map(row => ({
    schemaVersion: TRAINING_SCHEMA_VERSION,
    predictionId: row.predictionId,
    runId: row.runId,
    gameId: row.gameId,
    playerId: row.playerId,
    playerName: row.playerName,
    sport: row.sport,
    league: row.league,
    season: row.season,
    scheduledAt: row.scheduledAt,
    generatedAt: row.generatedAt,
    cutoffAt: row.cutoffAt,
    modelName: row.modelName,
    modelVersion: row.modelVersion,
    ...(outcomesOnly ? {} : {
      featureSnapshot: parseJson(row.featureSnapshotJson, {}),
      forecast: {
        minutes: parseJson(row.minutesJson, {}),
        production: parseJson(row.productionJson, {}),
        probabilities: parseJson(row.probabilitiesJson, {}),
      },
    }),
    actual: parseJson(row.actualJson, null),
    actualRecordedAt: row.actualRecordedAt,
  }));
  const didNotPlay = row => row.actual?.played === false || row.actual?.status === 'did-not-play';
  const dnpRows = settledRows.filter(didNotPlay);
  const eligibleRows = settledRows.filter(row => !didNotPlay(row));
  const deduped = new Map();
  for (const row of eligibleRows) {
    const key = predictionOutcomeKey(row);
    const current = deduped.get(key);
    if (!current || isLaterForecast(row, current)) deduped.set(key, row);
  }
  // One outcome is one training row. When several model versions forecast the same player-game,
  // keep the newest version so the readiness gate and holdout never count an outcome twice.
  const byOutcome = new Map();
  for (const row of deduped.values()) {
    const key = `${row.playerId}:${row.gameId}`;
    const current = byOutcome.get(key);
    const versionOrder = current ? compareModelVersion(row.modelVersion, current.modelVersion) : 1;
    if (!current || versionOrder > 0 || (versionOrder === 0 && isLaterForecast(row, current))) byOutcome.set(key, row);
  }
  return {
    rows: [...byOutcome.values()].sort((a, b) => String(a.actualRecordedAt || '').localeCompare(String(b.actualRecordedAt || ''))
      || String(a.scheduledAt || '').localeCompare(String(b.scheduledAt || ''))
      || String(a.playerName || '').localeCompare(String(b.playerName || ''))
      || String(a.predictionId || '').localeCompare(String(b.predictionId || ''))),
    dnpRows,
    settledRows,
    duplicateOutcomeRows: Math.max(0, eligibleRows.length - deduped.size),
    supersededVersionRows: Math.max(0, deduped.size - byOutcome.size),
  };
}

function listPredictionTrainingRows(db, options = {}) {
  return loadPredictionTrainingRows(db, options).rows;
}

function getPredictionTrainingReadiness(db, {
  sport = 'basketball',
  season = '2026/27',
  runId = null,
  minimumRows = 50,
  preferredRows = 300,
} = {}) {
  if (!Number.isSafeInteger(minimumRows) || minimumRows < 1) throw new Error('minimumRows must be a positive integer');
  if (!Number.isSafeInteger(preferredRows) || preferredRows < minimumRows) throw new Error('preferredRows must be at least minimumRows');
  const loaded = loadPredictionTrainingRows(db, {sport, season, runId, outcomesOnly: true});
  const rows = loaded.rows;
  const statRows = Object.fromEntries(TRAINING_STAT_KEYS.map(key => [key, rows.filter(row => Number.isFinite(Number(row.actual?.[key]))).length]));
  const ids = rows.map(row => row.predictionId);
  const duplicatePredictionIds = ids.length - new Set(ids).size;
  const cutoffViolations = rows.filter(row => Date.parse(row.cutoffAt) >= Date.parse(row.scheduledAt)).length;
  const models = [...new Map(rows.map(row => [`${row.modelName}:${row.modelVersion}`, {name: row.modelName, version: row.modelVersion, rows: 0}])).values()];
  rows.forEach(row => {
    const model = models.find(value => value.name === row.modelName && value.version === row.modelVersion);
    if (model) model.rows++;
  });
  // Optional markets are expected to be sparse while providers are being
  // backfilled. Keep the core baseline gate stable; optional columns still
  // report their own coverage and can be promoted once populated.
  const missingRows = Math.max(0, minimumRows - Math.min(rows.length, ...REQUIRED_TRAINING_STAT_KEYS.map(key => statRows[key])));
  const readyForTraining = missingRows === 0 && duplicatePredictionIds === 0 && cutoffViolations === 0;
  const nextStep = readyForTraining
    ? (rows.length >= preferredRows ? 'Preferred sample size reached; run the Python challenger.' : `Minimum sample reached; collect ${preferredRows - rows.length} more rows for the preferred sample.`)
    : `Collect ${missingRows} more settled rows before training.`;
  return {
    schemaVersion: TRAINING_SCHEMA_VERSION,
    sport,
    season,
    settledRows: rows.length,
    settledDnpRows: loaded.dnpRows.length,
    statRows,
    missingRows,
    readyForTraining,
    threshold: {minimumRows, preferredRows},
    quality: {duplicatePredictionIds, duplicateOutcomeRows: loaded.duplicateOutcomeRows, supersededVersionRows: loaded.supersededVersionRows, cutoffViolations},
    dateRange: {
      from: rows.length ? rows.map(row => row.scheduledAt).sort()[0] : null,
      to: rows.length ? rows.map(row => row.scheduledAt).sort().at(-1) : null,
    },
    models,
    nextStep,
  };
}

const TRAINING_COLUMNS = [
  'schemaVersion', 'predictionId', 'runId', 'gameId', 'playerId', 'playerName', 'sport', 'league', 'season',
  'scheduledAt', 'generatedAt', 'cutoffAt', 'modelName', 'modelVersion', 'minutesEstimate', 'minutesLower',
  'minutesUpper', 'pointsEstimate', 'pointsLower', 'pointsUpper', 'reboundsEstimate', 'reboundsLower',
  'reboundsUpper', 'assistsEstimate', 'assistsLower', 'assistsUpper', 'threesEstimate', 'threesLower',
  'threesUpper', 'turnoversEstimate', 'turnoversLower', 'turnoversUpper', 'blocksEstimate', 'blocksLower', 'blocksUpper',
  'pointsReboundsEstimate', 'pointsReboundsLower', 'pointsReboundsUpper', 'praEstimate', 'praLower', 'praUpper',
  'pointsAssistsEstimate', 'pointsAssistsLower', 'pointsAssistsUpper',
  'assistsReboundsEstimate', 'assistsReboundsLower', 'assistsReboundsUpper', 'stealsBlocksEstimate', 'stealsBlocksLower', 'stealsBlocksUpper',
  'firstQuarterPointsEstimate', 'firstQuarterPointsLower', 'firstQuarterPointsUpper', 'personalFoulsEstimate', 'personalFoulsLower', 'personalFoulsUpper',
  'confidence', 'actualMinutes', 'actualPoints', 'actualRebounds', 'actualAssists', 'actualThrees', 'actualTurnovers', 'actualBlocks',
  'actualPointsRebounds', 'actualPointsAssists', 'actualPra', 'actualAssistsRebounds', 'actualStealsBlocks', 'actualFirstQuarterPoints', 'actualPersonalFouls',
  'actualRecordedAt', 'featureSnapshotJson',
];

function valueAt(value, pathParts) {
  return pathParts.reduce((current, part) => current == null ? null : current[part], value);
}

function flatTrainingRow(row) {
  const forecast = row.forecast || {};
  const production = forecast.production || {};
  const actual = row.actual || {};
  const flat = {
    schemaVersion: row.schemaVersion,
    predictionId: row.predictionId,
    runId: row.runId,
    gameId: row.gameId,
    playerId: row.playerId,
    playerName: row.playerName,
    sport: row.sport,
    league: row.league,
    season: row.season,
    scheduledAt: row.scheduledAt,
    generatedAt: row.generatedAt,
    cutoffAt: row.cutoffAt,
    modelName: row.modelName,
    modelVersion: row.modelVersion,
    minutesEstimate: valueAt(forecast.minutes, ['estimate']),
    minutesLower: valueAt(forecast.minutes, ['lower']),
    minutesUpper: valueAt(forecast.minutes, ['upper']),
    pointsEstimate: valueAt(production.points, ['estimate']),
    pointsLower: valueAt(production.points, ['lower']),
    pointsUpper: valueAt(production.points, ['upper']),
    reboundsEstimate: valueAt(production.rebounds, ['estimate']),
    reboundsLower: valueAt(production.rebounds, ['lower']),
    reboundsUpper: valueAt(production.rebounds, ['upper']),
    assistsEstimate: valueAt(production.assists, ['estimate']),
    assistsLower: valueAt(production.assists, ['lower']),
    assistsUpper: valueAt(production.assists, ['upper']),
    threesEstimate: valueAt(production.threes, ['estimate']),
    threesLower: valueAt(production.threes, ['lower']),
    threesUpper: valueAt(production.threes, ['upper']),
    praEstimate: valueAt(production.pra, ['estimate']),
    praLower: valueAt(production.pra, ['lower']),
    praUpper: valueAt(production.pra, ['upper']),
    confidence: valueAt(forecast.probabilities, ['confidence']),
    actualMinutes: actual.minutes ?? null,
    actualPoints: actual.points ?? null,
    actualRebounds: actual.rebounds ?? null,
    actualAssists: actual.assists ?? null,
    actualThrees: actual.threes ?? null,
    actualPra: actual.pra ?? null,
    actualRecordedAt: row.actualRecordedAt,
    featureSnapshotJson: JSON.stringify(row.featureSnapshot || {}),
  };
  for (const key of TRAINING_PRODUCTION_KEYS) {
    flat[`${key}Estimate`] = valueAt(production[key], ['estimate']);
    flat[`${key}Lower`] = valueAt(production[key], ['lower']);
    flat[`${key}Upper`] = valueAt(production[key], ['upper']);
    flat[`actual${key[0].toUpperCase()}${key.slice(1)}`] = actual[key] ?? null;
  }
  return flat;
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function serializePredictionTraining(rows, {format = 'jsonl'} = {}) {
  const normalizedFormat = String(format).toLowerCase();
  if (!['jsonl', 'csv'].includes(normalizedFormat)) throw new Error('training export format must be jsonl or csv');
  if (normalizedFormat === 'jsonl') {
    return rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
  }
  const flatRows = rows.map(flatTrainingRow);
  return [
    TRAINING_COLUMNS.join(','),
    ...flatRows.map(row => TRAINING_COLUMNS.map(column => csvCell(row[column])).join(',')),
  ].join('\n') + '\n';
}

function writePredictionTrainingExport(db, {sport = 'basketball', season = '2026/27', runId = null, outputPath, format = 'jsonl'} = {}) {
  if (typeof outputPath !== 'string' || !outputPath.trim()) throw new Error('training export outputPath is required');
  const rows = listPredictionTrainingRows(db, {sport, season, runId});
  const resolvedPath = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedPath), {recursive: true});
  if (rows.length === 0 && fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).size > 0) {
    throw new Error('refusing to replace a non-empty training export with an empty result');
  }
  const temporaryPath = `${resolvedPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, serializePredictionTraining(rows, {format}), 'utf8');
    fs.renameSync(temporaryPath, resolvedPath);
  } catch (error) {
    try { fs.unlinkSync(temporaryPath); } catch {}
    throw error;
  }
  return {schemaVersion: TRAINING_SCHEMA_VERSION, rows: rows.length, format: String(format).toLowerCase(), outputPath: resolvedPath};
}

module.exports = {
  TRAINING_SCHEMA_VERSION,
  TRAINING_COLUMNS,
  TRAINING_STAT_KEYS,
  TRAINING_PRODUCTION_KEYS,
  REQUIRED_TRAINING_STAT_KEYS,
  getPredictionTrainingReadiness,
  listPredictionTrainingRows,
  serializePredictionTraining,
  writePredictionTrainingExport,
};
