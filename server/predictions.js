'use strict';

const core = require('./prediction-core');
const generation = require('./prediction-generation');
const evaluation = require('./prediction-evaluation');
const queries = require('./prediction-queries');

module.exports = {
  RANGE_BASES: core.RANGE_BASES,
  rangeBasesFor: core.rangeBasesFor,
  attachRangeBases: core.attachRangeBases,
  MODEL_NAME: core.MODEL_NAME,
  MODEL_VERSION: core.MODEL_VERSION,
  generatePredictions: generation.generatePredictions,
  listPredictions: queries.listPredictions,
  getPredictionDetail: queries.getPredictionDetail,
  listDailySlate: queries.listDailySlate,
  listPlayerPredictionHistory: queries.listPlayerPredictionHistory,
  settlePredictions: generation.settlePredictions,
  evaluatePredictions: evaluation.evaluatePredictions,
  putAvailabilityEvidence: queries.putAvailabilityEvidence,
};
