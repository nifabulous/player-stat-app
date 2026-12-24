'use strict';

const {marketLineHistory, closingLineValue} = require('./market-history');

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]+$/.test(value);
}

function handleMarketHistoryRequest(db, url, {send}) {
  const gameId = url.searchParams.get('gameId');
  if (!gameId || !validId(gameId)) return send(400, {error: 'game id is required and invalid'});
  const playerId = url.searchParams.get('playerId');
  const teamId = url.searchParams.get('teamId');
  for (const [label, value] of [['player id', playerId], ['team id', teamId]]) {
    if (value !== null && !validId(value)) return send(400, {error: `${label} is invalid`});
  }
  const scope = url.searchParams.get('scope');
  if (scope !== null && !['player', 'team', 'game'].includes(scope)) return send(400, {error: 'scope must be player, team, or game'});
  const market = url.searchParams.get('market');
  if (market !== null && !/^[A-Za-z][A-Za-z0-9_+.-]{1,80}$/.test(market)) return send(400, {error: 'market is invalid'});
  const selection = url.searchParams.get('selection');
  const provider = url.searchParams.get('provider');
  const scheduledAt = url.searchParams.get('scheduledAt');
  if (scheduledAt !== null && !Number.isFinite(Date.parse(scheduledAt))) return send(400, {error: 'scheduledAt must be an ISO timestamp'});
  const limitText = url.searchParams.get('limit') || '500';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 1000) return send(400, {error: 'limit must be between 1 and 1000'});
  const game = db.prepare('SELECT 1 AS found FROM games WHERE id = ?').get(gameId);
  if (!game) return send(404, {error: 'game not found'});
  const side = url.searchParams.get('side');
  const entryLine = url.searchParams.get('line');
  const entryOdds = url.searchParams.get('odds');
  if (side !== null && !['over', 'under'].includes(side)) return send(400, {error: 'side must be over or under'});
  if ((entryLine === null) !== (entryOdds === null) || (side === null && (entryLine !== null || entryOdds !== null))) {
    return send(400, {error: 'side, line, and odds must be supplied together'});
  }
  if (entryLine !== null && (!Number.isFinite(Number(entryLine)) || !Number.isFinite(Number(entryOdds)) || Number(entryOdds) <= 1)) {
    return send(400, {error: 'line and odds must be valid decimal values'});
  }
  const history = marketLineHistory(db, {gameId, playerId, teamId, scope, market, selection, provider, scheduledAt,
    line: entryLine === null ? null : Number(entryLine), limit: Number(limitText)});
  const clv = side ? closingLineValue({recommendation: {side, line: Number(entryLine), odds: Number(entryOdds)}, closing: history.closingForLine}) : null;
  return send(200, {researchOnly: true, history, closingLineValue: clv});
}

module.exports = {handleMarketHistoryRequest};
