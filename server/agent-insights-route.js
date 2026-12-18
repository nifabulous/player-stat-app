'use strict';

const {getAgentInsights} = require('./agent-insights');
const {getAgentEffectiveness} = require('./agent-effectiveness');
const {getSelectionDecisionHistory} = require('./agent-selection-history');

function handleAgentInsightsRequest({db, url, send}) {
  const sport = url.searchParams.get('sport') || 'basketball';
  if (sport !== 'basketball') return send(400, {error: 'agent insights currently support basketball only'});
  if (url.pathname === '/api/agents/selection-history') {
    const selectionId = (url.searchParams.get('selectionId') || '').trim();
    if (!selectionId || selectionId.length > 200) return send(400, {error: 'selectionId is required'});
    const history = getSelectionDecisionHistory(db, {selectionId, sport});
    return history ? send(200, history) : send(404, {error: 'selection not found'});
  }
  const seasonText = url.searchParams.get('season');
  if (seasonText !== null && !/^\d{4}\/\d{2}$/.test(seasonText)) return send(400, {error: 'season must be YYYY/YY'});
  const season = seasonText || '2026/27';
  if (url.pathname === '/api/agents/effectiveness') {
    return send(200, getAgentEffectiveness(db, {sport, season}));
  }
  const limitText = url.searchParams.get('limit') || '100';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 500) return send(400, {error: 'limit must be between 1 and 500'});
  try { return send(200, getAgentInsights(db, {sport, season, limit: Number(limitText)})); }
  catch (error) {
    if (String(error.message || '').startsWith('agent insight history exceeds ')) return send(400, {error: error.message});
    throw error;
  }
}

module.exports = {handleAgentInsightsRequest};
