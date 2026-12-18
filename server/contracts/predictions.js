'use strict';

const {finite, object, text, timestamp} = require('./validation');

function normalizeProbabilities(value, path = 'prediction.probabilities') {
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined) { output[key] = null; continue; }
    if (typeof item === 'object' && !Array.isArray(item)) { output[key] = normalizeProbabilities(item, `${path}.${key}`); continue; }
    output[key] = finite(item, `${path}.${key}`, {min: 0, max: 1});
  }
  return output;
}

function validateCutoff(value, cutoffAt, path = 'prediction') {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    const itemPath = `${path}.${key}`;
    if (/(At|_at|Timestamp|timestamp)(Ms|_ms)?$/i.test(key)) {
      if (typeof item !== 'string' || !Number.isFinite(Date.parse(item))) throw new Error(`${itemPath} must be a valid ISO timestamp`);
      if (Date.parse(item) > Date.parse(cutoffAt)) throw new Error(`${itemPath} is after prediction.cutoffAt`);
      continue;
    }
    if (item && typeof item === 'object') { validateCutoff(item, cutoffAt, itemPath); continue; }
  }
}

function normalizePrediction(input) {
  const value = object(input, 'prediction');
  const generatedAt = timestamp(value.generatedAt, 'prediction.generatedAt');
  const cutoffAt = timestamp(value.cutoffAt, 'prediction.cutoffAt');
  const scheduledAt = timestamp(value.scheduledAt, 'prediction.scheduledAt');
  if (cutoffAt > generatedAt || generatedAt > scheduledAt) throw new Error('prediction timestamps are not point-in-time ordered');
  const probabilities = normalizeProbabilities(object(value.probabilities || {}, 'prediction.probabilities'));
  validateCutoff(value.markets || {}, cutoffAt, 'prediction.markets');
  validateCutoff(value.featureSnapshot || {}, cutoffAt, 'prediction.featureSnapshot');
  return {
    id: text(value.id, 'prediction.id'), sport: text(value.sport, 'prediction.sport'),
    competition: text(value.competition, 'prediction.competition'), season: text(value.season, 'prediction.season'),
    gameId: text(value.gameId, 'prediction.gameId'), playerId: text(value.playerId, 'prediction.playerId', {required: false}),
    generatedAt, cutoffAt, scheduledAt, minutes: value.minutes === null || value.minutes === undefined ? null : finite(value.minutes, 'prediction.minutes', {min: 0}),
    markets: object(value.markets || {}, 'prediction.markets'), probabilities,
    featureSnapshot: object(value.featureSnapshot || {}, 'prediction.featureSnapshot'),
    confidence: finite(value.confidence, 'prediction.confidence', {min: 0, max: 1}),
  };
}

module.exports = {normalizePrediction};
