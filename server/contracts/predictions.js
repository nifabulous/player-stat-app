'use strict';

const {finite, object, text, timestamp} = require('./validation');

function normalizePrediction(input) {
  const value = object(input, 'prediction');
  const generatedAt = timestamp(value.generatedAt, 'prediction.generatedAt');
  const cutoffAt = timestamp(value.cutoffAt, 'prediction.cutoffAt');
  const scheduledAt = timestamp(value.scheduledAt, 'prediction.scheduledAt');
  if (cutoffAt > generatedAt || generatedAt > scheduledAt) throw new Error('prediction timestamps are not point-in-time ordered');
  const probabilities = object(value.probabilities || {}, 'prediction.probabilities');
  const validateProbabilities = (current, path) => {
    for (const [key, item] of Object.entries(current)) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'object' && !Array.isArray(item)) { validateProbabilities(item, `${path}.${key}`); continue; }
      finite(item, `${path}.${key}`, {min: 0, max: 1});
    }
  };
  validateProbabilities(probabilities, 'prediction.probabilities');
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
