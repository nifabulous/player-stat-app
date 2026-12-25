'use strict';

const {listMarketLines} = require('./market-lines');
const {closingQuote, normalizeTwoWayOdds} = require('./market-math');
const {finite} = require('./prediction-core');

function round(value) {
  return Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) / 100 : null;
}

// One capture is what one bookmaker offered for one market at one time. Without every filter, rows that share a capture
// time can belong to different captures, and those are never mixed.
const captureKey = row => JSON.stringify([row.capturedAt, row.provider, row.market, row.playerId, row.teamId, row.selection]);

// The row that stands for the first (0) or last (-1) capture that has a price for both sides.
function pricedRow(rows, at, line = null) {
  const priced = rows.filter(row => row.line !== null && normalizeTwoWayOdds(row.overOdds, row.underOdds));
  if (!priced.length) return null;
  const key = captureKey(priced.at(at));
  return closingQuote(priced.filter(row => captureKey(row) === key), line)?.row ?? null;
}

// Markets that never have a price for both sides, such as moneylines, show their first or last row. A pick is never
// compared with such a row.
const snapshotRow = (rows, at = -1) => pricedRow(rows, at) ?? rows.at(at) ?? null;

// Prices imported after tip-off. A backdated capture time could otherwise rewrite the closing price.
function importedAfter(db, tipoff, {gameId, playerId, market}) {
  const scope = [['game_id', gameId], ['player_id', playerId], ['market', market]].filter(([, id]) => id);
  return new Set(db.prepare(`SELECT id FROM market_lines WHERE ${scope.map(([column]) => `${column} = ? AND `).join('')}
    julianday(imported_at) > julianday(?)`).all(...scope.map(([, id]) => id), tipoff).map(row => row.id));
}

// Until a game starts, its latest price can still be replaced, so no price is a closing price yet.
const hasStarted = (tipoff, now) => Date.parse(tipoff) <= Date.parse(now);

// `line` is the line of a pick. It only selects `closingForLine`, the closing row that pick is compared with.
function marketLineHistory(db, {
  gameId,
  playerId = null,
  teamId = null,
  scope = null,
  market = null,
  selection = null,
  provider = null,
  scheduledAt = null,
  line = null,
  limit = 500,
  now = new Date().toISOString(),
} = {}) {
  const allRows = listMarketLines(db, {gameId, playerId, teamId, scope, market, selection, provider, limit: null})
    .sort((left, right) => String(left.capturedAt).localeCompare(String(right.capturedAt))
      || captureKey(left).localeCompare(captureKey(right)) || String(left.id).localeCompare(String(right.id)));
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 500));
  const rows = allRows.slice(-safeLimit);
  const game = gameId ? db.prepare('SELECT scheduled_at AS scheduledAt FROM games WHERE id = ?').get(gameId) : null;
  const tipoff = scheduledAt || game?.scheduledAt || null;
  // `scheduledAt` can come from the caller, so the stored tip-off must have passed as well.
  const started = hasStarted(tipoff, now) && hasStarted(game?.scheduledAt ?? tipoff, now);
  let preTip = allRows;
  if (tipoff && Number.isFinite(Date.parse(tipoff))) {
    const late = importedAfter(db, new Date(tipoff).toISOString(), {gameId, playerId, market});
    preTip = allRows.filter(row => Date.parse(row.capturedAt) <= Date.parse(tipoff) && !late.has(row.id));
  }
  const opening = snapshotRow(allRows, 0);
  const latest = snapshotRow(allRows);
  const closing = snapshotRow(preTip);
  // Prices of two different lines say nothing about how a price moved, so follow the opening line into the closing capture.
  const openingLineAtClose = opening ? pricedRow(preTip, -1, opening.line) : null;
  const oddsMovement = side => (openingLineAtClose?.line === opening?.line && finite(opening?.[side]) !== null
    ? round(openingLineAtClose[side] - opening[side]) : null);
  const windows = Object.fromEntries(['t24', 't1', 'closing']
    .map(name => [name, snapshotRow(preTip.filter(row => row.captureWindow === name))]));
  return {
    captures: allRows.length,
    opening,
    latest,
    closing,
    closingForLine: line === null || !started ? null : pricedRow(preTip, -1, line),
    windows,
    lineMovement: opening && closing && opening.line !== null && closing.line !== null ? round(closing.line - opening.line) : null,
    overOddsMovement: oddsMovement('overOdds'),
    underOddsMovement: oddsMovement('underOdds'),
    rows,
  };
}

// A pick has a closing-line value only when the closing row has a line and a price for the picked side. A line that
// moved with no price for that side is unavailable: such a row is not an offer the pick could have been made at, and
// its line says nothing about where the market closed.
function closingLineValue({recommendation, closing} = {}) {
  const side = recommendation?.side === 'under' ? 'under' : recommendation?.side === 'over' ? 'over' : null;
  const entryLine = finite(recommendation?.line);
  const entryOdds = finite(recommendation?.odds);
  const closeLine = finite(closing?.line);
  const closeOdds = finite(closing?.[side === 'over' ? 'overOdds' : 'underOdds']);
  if (!side || [entryLine, entryOdds, closeLine, closeOdds].includes(null)) {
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

module.exports = {closingLineValue, hasStarted, marketLineHistory, pricedRow};
