'use strict';

const {finite, object, text, timestamp} = require('./validation');

function normalizeProbabilities(value, path = 'prediction.probabilities') {
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error(`${path}.${key} is not a safe probability key`);
    if (item === null || item === undefined) { output[key] = null; continue; }
    if (typeof item === 'object' && !Array.isArray(item)) { output[key] = normalizeProbabilities(item, `${path}.${key}`); continue; }
    output[key] = finite(item, `${path}.${key}`, {min: 0, max: 1});
  }
  return output;
}

function temporalKeyKind(key) {
  const normalized = String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const tokens = normalized.split('_').filter(Boolean);
  const epochIndex = tokens.lastIndexOf('epoch');
  if (epochIndex >= 0) {
    const unit = tokens[epochIndex + 1];
    if (unit === 'ms' || unit === 'milliseconds') return 'epochMs';
    if (unit === 's' || unit === 'seconds') return 'epochSeconds';
    return 'epoch';
  }
  if (tokens.some(token => ['at', 'date', 'time', 'timestamp', 'on'].includes(token))) return 'iso';
  return null;
}

function epochTimestamp(value, field, unit) {
  const numeric = finite(value, field, {required: true});
  if (!Number.isSafeInteger(numeric) || numeric < 0) throw new Error(`${field} must be a non-negative integer epoch`);
  const milliseconds = unit === 'seconds' ? numeric * 1000 : numeric;
  const result = new Date(milliseconds);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid epoch`);
  return result.toISOString();
}

function validateCutoff(value, cutoffAt, path = 'prediction') {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    const itemPath = `${path}.${key}`;
    const temporalKind = temporalKeyKind(key);
    if (temporalKind) {
      if (temporalKind === 'epoch') throw new Error(`${itemPath} must use explicit epoch units`);
      const observedAt = temporalKind === 'epochMs'
        ? epochTimestamp(item, itemPath, 'milliseconds')
        : temporalKind === 'epochSeconds'
          ? epochTimestamp(item, itemPath, 'seconds')
          : timestamp(item, itemPath);
      if (observedAt > cutoffAt) throw new Error(`${itemPath} is after prediction.cutoffAt`);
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
