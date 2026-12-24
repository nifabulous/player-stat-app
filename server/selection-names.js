'use strict';

// Readable names for the players and games that a list of selections refers to. Each lookup asks for just the ids it
// is given, so a caller that returns one page pays for that page only.

const ID_BATCH = 200; // Keeps each query well inside the parameter limit.

function batches(ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  return Array.from({length: Math.ceil(wanted.length / ID_BATCH)}, (_, index) => wanted.slice(index * ID_BATCH, (index + 1) * ID_BATCH));
}

// Runs a query for just the ids the selections name.
const rowsFor = (db, ids, sql) => batches(ids).flatMap(batch => db.prepare(sql(batch.map(() => '?').join(','))).all(...batch));

const playerNames = (db, ids) => new Map(rowsFor(db, ids, marks => `SELECT id,
    COALESCE(preferred_name, display_name) AS name FROM canonical_players WHERE id IN (${marks})`)
  .map(row => [row.id, row.name]));

const gameLabels = (db, ids) => new Map(rowsFor(db, ids, marks => `SELECT g.id, a.name AS away, h.name AS home
    FROM games g JOIN canonical_teams h ON h.id = g.home_team_id JOIN canonical_teams a ON a.id = g.away_team_id
    WHERE g.id IN (${marks})`)
  .map(row => [row.id, `${row.away} at ${row.home}`]));

module.exports = {ID_BATCH, rowsFor, playerNames, gameLabels};
