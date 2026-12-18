'use strict';

const {resolveCompetition} = require('../platform/competition-registry');

const AGENT_CAPABILITIES = Object.freeze({
  basketball: Object.freeze(['integrity', 'research', 'minutes', 'analyst', 'critic', 'postgame', 'market', 'head', 'strategy', 'model-improvement', 'ticket-analysis', 'briefing', 'conversational']),
  football: Object.freeze(['integrity', 'postgame']),
});

function resolveAgentAdapter({sport = 'basketball', competition = null} = {}) {
  const sportKey = String(sport || '').trim().toLowerCase();
  const capabilities = AGENT_CAPABILITIES[sportKey];
  if (!capabilities) throw new Error(`unsupported sport: ${sport}`);
  if (competition === null || competition === undefined || ['','global'].includes(String(competition).trim().toLowerCase())) {
    return {sport: sportKey, competition: 'global', competitionKey: null, competitionLabel: null, capabilities};
  }
  const resolved = resolveCompetition(sportKey, competition);
  if (!resolved) throw new Error(`unknown ${sportKey} competition: ${competition}`);
  return {
    sport: sportKey,
    competition: `${sportKey}:${resolved.key}`,
    competitionKey: resolved.key,
    competitionLabel: resolved.label,
    capabilities,
  };
}

function supportsAgent(adapter, agentName) {
  return adapter.capabilities.includes(agentName);
}

function skippedAgentResult(adapter, agentName) {
  return {
    status: 'skipped',
    reason: 'agent-not-supported-for-sport',
    agent: agentName,
    sport: adapter.sport,
    competition: adapter.competition,
    supportedAgents: [...adapter.capabilities],
  };
}

module.exports = {AGENT_CAPABILITIES, resolveAgentAdapter, skippedAgentResult, supportsAgent};
