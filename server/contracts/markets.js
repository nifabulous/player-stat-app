'use strict';

const {finite, object, text, timestamp} = require('./validation');

function normalizeMarketQuote(input) {
  const value = object(input, 'market quote');
  const capturedAt = timestamp(value.capturedAt, 'market.capturedAt');
  const scheduledAt = timestamp(value.scheduledAt, 'market.scheduledAt');
  if (capturedAt > scheduledAt) throw new Error('market quote is post-kickoff');
  const cutoffAt = value.cutoffAt === undefined || value.cutoffAt === null ? null : timestamp(value.cutoffAt, 'market.cutoffAt');
  if (cutoffAt && capturedAt > cutoffAt) throw new Error('market quote is post-cutoff');
  const odds = finite(value.odds, 'market.odds', {min: 1.0000001});
  return {
    id: text(value.id, 'market.id', {required: false}), provider: text(value.provider, 'market.provider'),
    gameId: text(value.gameId, 'market.gameId'), playerId: text(value.playerId, 'market.playerId', {required: false}),
    teamId: text(value.teamId, 'market.teamId', {required: false}), market: text(value.market, 'market.market'),
    selection: text(value.selection, 'market.selection', {required: false}), line: finite(value.line, 'market.line'), odds,
    capturedAt, cutoffAt, scheduledAt, sourceUrl: text(value.sourceUrl, 'market.sourceUrl', {required: false}), payload: value.payload || {},
  };
}

module.exports = {normalizeMarketQuote};
