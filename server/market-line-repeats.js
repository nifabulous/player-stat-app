'use strict';

// A capture every five minutes mostly repeats the price before it. Of a run of one unchanged price, the first row, the
// latest row and one row every six hours stay; the rows between say nothing new.

const KEEP_EVERY_MS = 6 * 3_600_000;
const COLUMNS = 'id, captured_at AS capturedAt, odds, over_odds AS overOdds, under_odds AS underOdds, source_url AS sourceUrl, payload_json AS payloadJson';

function described(row) {
  let payload = {};
  try { payload = JSON.parse(row.payloadJson) || {}; } catch { /* an unreadable payload only differs by its columns */ }
  return {
    ...row,
    captureWindow: payload.captureWindow ?? null,
    price: JSON.stringify([row.odds, row.overOdds, row.underOdds, row.sourceUrl, payload.product, payload.period,
      payload.includesOvertime, payload.observed, payload.isFresh, payload.estimated]),
  };
}

const snapshotKey = (gameId, capturedAt) => `${gameId}|${capturedAt}`;

// Captures a pick was priced from. The ledger reads their import time back, so they are never removed.
function pickedSnapshots(db, gameIds) {
  const marks = gameIds.map(() => '?').join(', ');
  return new Set(db.prepare(`SELECT DISTINCT game_id AS gameId, quote_captured_at AS capturedAt FROM prediction_selections
    WHERE game_id IN (${marks})`).all(...gameIds).map(row => snapshotKey(row.gameId, row.capturedAt)));
}

// `middle` can go when the rows on both sides of it already say the same thing. The last row before tip-off always
// stays, because closing prices are read from it.
function canRemove({kept, middle, next, tip, gameId, picked}) {
  return middle.price === kept.price && next.price === kept.price && !middle.captureWindow
    && Date.parse(next.capturedAt) - Date.parse(kept.capturedAt) <= KEEP_EVERY_MS
    && Date.parse(next.capturedAt) < Date.parse(tip)
    && !picked.has(snapshotKey(gameId, middle.capturedAt));
}

// Call after inserting `row`. Returns whether its price differs from the capture before it.
function createRepeatPruner(db, {gameIds}) {
  const previous = db.prepare(`SELECT ${COLUMNS} FROM market_lines
    WHERE game_id = ? AND player_id IS ? AND team_id IS ? AND market = ? AND provider = ? AND selection IS ?
      AND line IS ? AND id <> ? ORDER BY captured_at DESC LIMIT 2`);
  const inserted = db.prepare(`SELECT ${COLUMNS} FROM market_lines WHERE id = ?`);
  const tipOf = db.prepare('SELECT scheduled_at AS tip FROM games WHERE id = ?');
  const remove = db.prepare('DELETE FROM market_lines WHERE id = ?');
  const picked = pickedSnapshots(db, gameIds);
  return function prune({id, provider, gameId, playerId, teamId, market, selection, line}) {
    const [middle, kept] = previous.all(gameId, playerId, teamId, market, provider, selection, line, id).map(described);
    if (!middle) return true;
    const next = described(inserted.get(id));
    // An older capture imported late leaves the newer rows as they are.
    if (middle.capturedAt > next.capturedAt) return middle.price !== next.price;
    if (kept && canRemove({kept, middle, next, tip: tipOf.get(gameId)?.tip, gameId, picked})) remove.run(middle.id);
    return middle.price !== next.price;
  };
}

// The same rule over rows already stored.
function pruneRepeatedLines(db, {apply = false} = {}) {
  const gameIds = db.prepare('SELECT DISTINCT game_id AS gameId FROM market_lines').all().map(row => row.gameId);
  const tips = new Map(db.prepare('SELECT id, scheduled_at AS tip FROM games').all().map(row => [row.id, row.tip]));
  const picked = gameIds.length ? pickedSnapshots(db, gameIds) : new Set();
  const rows = db.prepare(`SELECT ${COLUMNS}, game_id AS gameId,
      json_array(provider, game_id, player_id, team_id, market, selection, line) AS series
    FROM market_lines ORDER BY provider, game_id, player_id, team_id, market, selection, line, captured_at`);
  const removable = [];
  let scanned = 0;
  let series = null;
  let kept = null;
  let middle = null;
  for (const raw of rows.iterate()) {
    scanned += 1;
    const row = described(raw);
    if (row.series !== series) {
      series = row.series;
      kept = row;
      middle = null;
      continue;
    }
    if (middle) {
      if (canRemove({kept, middle, next: row, tip: tips.get(row.gameId), gameId: row.gameId, picked})) removable.push(middle.id);
      else kept = middle;
    }
    middle = row;
  }
  let removed = 0;
  if (apply && removable.length) {
    const remove = db.prepare('DELETE FROM market_lines WHERE id = ?');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of removable) removed += Number(remove.run(id).changes);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {scanned, removable: removable.length, removed};
}

module.exports = {KEEP_EVERY_MS, createRepeatPruner, pruneRepeatedLines};
