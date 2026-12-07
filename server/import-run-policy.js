'use strict';

function classifyPayloadChange(existing, nextHash) {
  if (!existing) return 'new';
  return existing.payloadHash === nextHash ? 'unchanged' : 'changed';
}

function shouldRebuildReadModel(counters = {}) {
  return Number(counters.canonicalGamesChanged || 0) > 0
    || Number(counters.playerLinesChanged || 0) > 0
    || Number(counters.positionEvidenceRows || 0) > 0;
}

module.exports = {classifyPayloadChange, shouldRebuildReadModel};
