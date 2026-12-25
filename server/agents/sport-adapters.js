'use strict';

const {getCompetition, resolveCompetition} = require('../platform/competition-registry');
const {listSupportedStats} = require('./basketball-stat-specs');

const AGENT_CAPABILITIES = Object.freeze({
  basketball: Object.freeze(['integrity', 'research', 'minutes', 'analyst', 'critic', 'postgame', 'market', 'head', 'strategy', 'model-improvement', 'ticket-analysis', 'briefing', 'conversational', 'three-pm', 'pf', ...listSupportedStats()]),
  football: Object.freeze(['integrity', 'postgame']),
});

function resolveAgentAdapter({sport = 'basketball', competition = null} = {}) {
  const sportKey = String(sport || '').trim().toLowerCase();
  const capabilities = AGENT_CAPABILITIES[sportKey];
  if (!capabilities) throw new Error(`unsupported sport: ${sport}`);
  if (competition === null || competition === undefined || ['','global'].includes(String(competition).trim().toLowerCase())) {
    return {sport: sportKey, competition: 'global', competitionKey: null, competitionLabel: null, capabilities};
  }
  const rawCompetition = String(competition).trim();
  const prefix = `${sportKey}:`;
  const resolved = rawCompetition.toLowerCase().startsWith(prefix)
    ? getCompetition(sportKey, rawCompetition.slice(prefix.length))
    : resolveCompetition(sportKey, rawCompetition);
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
  if (!adapter.capabilities.includes(agentName)) return false;
  // Only loaders that filter their source rows by competition may run under
  // an explicit competition scope. The remaining agents stay available in
  // global sport mode until their loaders are competition-aware.
  return adapter.competition === 'global' || ['integrity', 'postgame'].includes(agentName);
}

function competitionLeague(competition) {
  if (!competition || competition === 'global') return null;
  const [sport, key] = String(competition).split(':');
  return getCompetition(sport, key)?.league || null;
}

function assertGlobalCompetition(competition, agentName) {
  if (competition && competition !== 'global') throw new Error(`${agentName} is not competition-scoped`);
}

function skippedAgentResult(adapter, agentName) {
  return {
    status: 'skipped',
    reason: adapter.competition === 'global' ? 'agent-not-supported-for-sport' : 'agent-not-scoped-to-competition',
    agent: agentName,
    sport: adapter.sport,
    competition: adapter.competition,
    supportedAgents: [...adapter.capabilities],
  };
}

module.exports = {AGENT_CAPABILITIES, assertGlobalCompetition, competitionLeague, resolveAgentAdapter, skippedAgentResult, supportsAgent};
