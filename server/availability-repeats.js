'use strict';

// Every injury import writes a row per listed player and upcoming game, mostly repeating the one before. Of a run of
// one unchanged record, the first row, the latest row and one row every six hours stay, the rule prices already follow.

const {KEEP_EVERY_MS} = require('./market-line-repeats');

const COLUMNS = `id, game_id AS gameId, player_id AS playerId, source, observed_at AS observedAt, status,
  expected_role AS expectedRole, starter_status AS starterStatus, source_url AS sourceUrl, confidence, payload_json AS payloadJson`;

// The athlete block describes the player, not the injury, so a change there alone is not a new record.
function described(row) {
  let report = row.payloadJson;
  try {
    const {athlete, ...rest} = JSON.parse(row.payloadJson) || {};
    report = rest;
  } catch { /* an unreadable payload only matches itself */ }
  return {...row, state: JSON.stringify([row.status, row.expectedRole, row.starterStatus, row.sourceUrl, row.confidence, report])};
}

// `middle` can go when the rows on both sides of it already say the same thing and are close enough together.
function canRemove({kept, middle, next}) {
  return middle.state === kept.state && next.state === kept.state
    && Date.parse(next.observedAt) - Date.parse(kept.observedAt) <= KEEP_EVERY_MS;
}

// Call after writing the row observed at `observedAt`. Removes the row before it when that row now says nothing new.
function createAvailabilityPruner(db) {
  const recent = db.prepare(`SELECT ${COLUMNS} FROM player_availability_evidence
    WHERE game_id = ? AND player_id = ? AND source = ? AND observed_at <= ? ORDER BY observed_at DESC LIMIT 3`);
  const remove = db.prepare('DELETE FROM player_availability_evidence WHERE id = ?');
  return function prune({gameId, playerId, source, observedAt}) {
    const [next, middle, kept] = recent.all(gameId, playerId, source, observedAt).map(described);
    if (kept && canRemove({kept, middle, next})) remove.run(middle.id);
  };
}

// The same rule over rows already stored.
function pruneRepeatedAvailability(db, {apply = false} = {}) {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM player_availability_evidence ORDER BY game_id, player_id, source, observed_at`);
  const removable = [];
  let scanned = 0;
  let series = null;
  let kept = null;
  let middle = null;
  for (const raw of rows.iterate()) {
    scanned += 1;
    const row = described(raw);
    const key = JSON.stringify([row.gameId, row.playerId, row.source]);
    if (key !== series) {
      series = key;
      kept = row;
      middle = null;
      continue;
    }
    if (middle) {
      if (canRemove({kept, middle, next: row})) removable.push(middle.id);
      else kept = middle;
    }
    middle = row;
  }
  let removed = 0;
  if (apply && removable.length) {
    const remove = db.prepare('DELETE FROM player_availability_evidence WHERE id = ?');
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

module.exports = {createAvailabilityPruner, pruneRepeatedAvailability};
