'use strict';

const {listMarketLines} = require('./market-lines');

function round(value) {
  return Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) / 100 : null;
}

function marketLineHistory(db, {
  gameId,
  playerId = null,
  teamId = null,
  scope = null,
  market = null,
  selection = null,
  provider = null,
  scheduledAt = null,
  limit = 500,
} = {}) {
  const allRows = listMarketLines(db, {gameId, playerId, teamId, scope, market, selection, provider, limit: null})
    .sort((left, right) => String(left.capturedAt).localeCompare(String(right.capturedAt)) || String(left.id).localeCompare(String(right.id)));
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 500));
  const rows = allRows.slice(-safeLimit);
  const game = gameId ? db.prepare('SELECT scheduled_at AS scheduledAt FROM games WHERE id = ?').get(gameId) : null;
  const tipoff = scheduledAt || game?.scheduledAt || null;
  const closingCandidates = tipoff && Number.isFinite(Date.parse(tipoff))
    ? rows.filter(row => Date.parse(row.capturedAt) <= Date.parse(tipoff))
    : rows;
  const opening = allRows[0] || null;
  const latest = allRows.at(-1) || null;
  const closing = closingCandidates.at(-1) || null;
  const windows = {t24: null, t1: null, closing: null};
  for (const row of allRows) {
    if (Object.prototype.hasOwnProperty.call(windows, row.captureWindow) && row.capturedAt <= (tipoff || '9999-12-31T23:59:59.999Z')) {
      windows[row.captureWindow] = row;
    }
  }
  return {
    captures: allRows.length,
    opening,
    latest,
    closing,
    windows,
    lineMovement: opening && closing && opening.line !== null && closing.line !== null ? round(closing.line - opening.line) : null,
    overOddsMovement: opening && closing && opening.overOdds !== null && closing.overOdds !== null ? round(closing.overOdds - opening.overOdds) : null,
    underOddsMovement: opening && closing && opening.underOdds !== null && closing.underOdds !== null ? round(closing.underOdds - opening.underOdds) : null,
    rows,
  };
}

function closingLineValue({recommendation, closing} = {}) {
  const side = recommendation?.side === 'under' ? 'under' : recommendation?.side === 'over' ? 'over' : null;
  const entryLine = Number(recommendation?.line);
  const entryOdds = Number(recommendation?.odds);
  const closeLine = Number(closing?.line);
  const closeOdds = Number(closing?.[side === 'over' ? 'overOdds' : 'underOdds']);
  if (!side || !Number.isFinite(entryLine) || !Number.isFinite(entryOdds) || !Number.isFinite(closeLine) || !Number.isFinite(closeOdds)) {
    return {available: false, lineValue: null, priceValue: null, favorable: null};
  }
  // Positive when the entry line is easier to win than the closing line: an over beats the close when the line rises,
  // and an under beats it when the line falls. performance-report.js calls the same moves "toward" the pick.
  const lineValue = side === 'over' ? closeLine - entryLine : entryLine - closeLine;
  // Decimal odds shorten when the market moves toward the selected side. A
  // bettor who entered before that move received the better price.
  const priceValue = closeOdds - entryOdds;
  return {available: true, lineValue: round(lineValue), priceValue: round(priceValue), favorable: lineValue > 0 || (lineValue === 0 && priceValue < 0)};
}

module.exports = {closingLineValue, marketLineHistory};
