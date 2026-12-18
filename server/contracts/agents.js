'use strict';

const {object, text, timestamp} = require('./validation');

function normalizeAgentAssessment(input) {
  const value = object(input, 'agent assessment');
  const decision = text(value.decision, 'assessment.decision');
  if (!['supported', 'uncertain', 'wait', 'unsupported'].includes(decision)) throw new Error('assessment.decision is invalid');
  return {
    agentName: text(value.agentName, 'assessment.agentName'), agentVersion: text(value.agentVersion, 'assessment.agentVersion'),
    sport: text(value.sport, 'assessment.sport'), competition: text(value.competition, 'assessment.competition'),
    season: text(value.season, 'assessment.season'), gameId: text(value.gameId, 'assessment.gameId'),
    selectionId: text(value.selectionId, 'assessment.selectionId', {required: false}), decision,
    reasonCodes: Array.isArray(value.reasonCodes) ? [...value.reasonCodes] : [],
    evidenceIds: Array.isArray(value.evidenceIds) ? [...value.evidenceIds] : [], decidedAt: timestamp(value.decidedAt, 'assessment.decidedAt'),
  };
}

module.exports = {normalizeAgentAssessment};
