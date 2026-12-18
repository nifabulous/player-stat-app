'use strict';

const {finite, object, text, timestamp} = require('./validation');

function normalizePrediction(input) {
  const value = object(input, 'prediction');
  const generatedAt = timestamp(value.generatedAt, 'prediction.generatedAt');
  const cutoffAt = timestamp(value.cutoffAt, 'prediction.cutoffAt');
  const scheduledAt = timestamp(value.scheduledAt, 'prediction.scheduledAt');
  if (cutoffAt > generatedAt || generatedAt > scheduledAt) throw new Error('prediction timestamps are not point-in-time ordered');
  return {
    id: text(value.id, 'prediction.id'), sport: text(value.sport, 'prediction.sport'),
    competition: text(value.competition, 'prediction.competition'), season: text(value.season, 'prediction.season'),
    gameId: text(value.gameId, 'prediction.gameId'), playerId: text(value.playerId, 'prediction.playerId', {required: false}),
    generatedAt, cutoffAt, scheduledAt, minutes: value.minutes === null || value.minutes === undefined ? null : finite(value.minutes, 'prediction.minutes', {min: 0}),
    markets: object(value.markets || {}, 'prediction.markets'), probabilities: object(value.probabilities || {}, 'prediction.probabilities'),
    featureSnapshot: object(value.featureSnapshot || {}, 'prediction.featureSnapshot'),
    confidence: finite(value.confidence, 'prediction.confidence', {min: 0, max: 1}),
  };
}

module.exports = {normalizePrediction};
