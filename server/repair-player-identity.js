'use strict';

// Splits two athletes that an old automatic merge fused into one canonical record.
// The spec names every row to move, restore or flag. Preconditions are checked inside the
// write transaction; any surprise aborts with no writes. A second run reports already-applied.

const {refreshPreferredNames} = require('./player-names');
const {rebuildCurrentBasketballDataset} = require('./rebuild-basketball-history');
const {settlePredictions} = require('./predictions');

const LINE_COLUMNS = ['game_id', 'player_id', 'team_id', 'provider', 'started', 'position', 'minutes', 'points', 'counts_json',
  'rating', 'source_url', 'updated_at', 'played', 'availability_status', 'not_played_reason'];
const FORECAST_COLUMNS = ['id', 'run_id', 'game_id', 'player_id', 'generated_at', 'cutoff_at', 'feature_snapshot_json',
  'minutes_json', 'production_json', 'probabilities_json', 'actual_json', 'actual_recorded_at'];

function fail(message) {
  throw new Error(`repair precondition failed: ${message}`);
}

function evidenceMatch(spec) {
  return `%/id/${spec.evidenceAthleteId}/%`;
}

function isApplied(db, spec) {
  const aliasesMoved = spec.aliases.every(alias => db.prepare(
    'SELECT canonical_player_id AS id FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?',
  ).get(alias.provider, alias.providerPlayerId, spec.season)?.id === spec.splitPlayerId);
  const restored = spec.forecastsToRestore.every(row => db.prepare('SELECT 1 AS found FROM player_predictions WHERE id = ?').get(row.id));
  return aliasesMoved && restored;
}

function planIdentityRepair(db, spec) {
  if (isApplied(db, spec)) return {status: 'already-applied', changes: null};
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  for (const id of [spec.keepPlayerId, spec.splitPlayerId]) {
    if (!one('SELECT 1 AS found FROM canonical_players WHERE id = ?', id)) fail(`canonical player ${id} is missing`);
  }
  for (const alias of spec.aliases) {
    const row = one('SELECT canonical_player_id AS id FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?', alias.provider, alias.providerPlayerId, spec.season);
    if (row?.id !== spec.keepPlayerId) fail(`alias ${alias.provider}/${alias.providerPlayerId} is not on the fused record`);
  }
  for (const line of spec.linesToSplit) {
    const row = one('SELECT minutes, points FROM player_game_lines WHERE game_id = ? AND player_id = ?', line.gameId, spec.keepPlayerId);
    if (!row || row.minutes !== line.minutes || row.points !== line.points) fail(`line ${line.gameId} does not match ${line.minutes} min ${line.points} pts`);
    if (one('SELECT 1 AS found FROM player_game_lines WHERE game_id = ? AND player_id = ?', line.gameId, spec.splitPlayerId)) fail(`split record already has a line in ${line.gameId}`);
  }
  const splitGames = new Set(spec.linesToSplit.map(line => line.gameId));
  for (const row of spec.linesToRestore) {
    if (!splitGames.has(row.game_id)) fail(`restored line ${row.game_id} is not one of the moved games`);
  }
  const injuryRows = one('SELECT COUNT(*) AS n FROM player_injury_reports WHERE provider_player_id = ? AND canonical_player_id = ?', spec.injuryProviderPlayerId, spec.keepPlayerId).n;
  const evidenceRows = one('SELECT COUNT(*) AS n FROM player_availability_evidence WHERE player_id = ? AND payload_json LIKE ?', spec.keepPlayerId, evidenceMatch(spec)).n;
  const evidenceConflicts = one(`SELECT COUNT(*) AS n FROM player_availability_evidence e
    JOIN player_availability_evidence s ON s.game_id = e.game_id AND s.source = e.source AND s.observed_at = e.observed_at AND s.player_id = ?
    WHERE e.player_id = ? AND e.payload_json LIKE ?`, spec.splitPlayerId, spec.keepPlayerId, evidenceMatch(spec)).n;
  if (evidenceConflicts) fail(`${evidenceConflicts} evidence rows would collide on the split record`);
  for (const id of spec.forecastsToSplit) {
    if (one('SELECT player_id AS id FROM player_predictions WHERE id = ?', id)?.id !== spec.keepPlayerId) fail(`forecast ${id} is not on the fused record`);
  }
  for (const row of spec.forecastsToRestore) {
    if (one('SELECT 1 AS found FROM player_predictions WHERE id = ?', row.id)) fail(`forecast ${row.id} already exists`);
  }
  for (const id of spec.forecastsToExclude.ids) {
    if (one('SELECT player_id AS id FROM player_predictions WHERE id = ?', id)?.id !== spec.keepPlayerId) fail(`forecast ${id} to exclude is not on the fused record`);
  }
  return {status: 'ready', changes: {
    aliases: spec.aliases.length,
    linesMoved: spec.linesToSplit.length,
    linesRestored: spec.linesToRestore.length,
    injuryRows,
    evidenceRows,
    forecastsMoved: spec.forecastsToSplit.length,
    forecastsRestored: spec.forecastsToRestore.length,
    forecastsExcluded: spec.forecastsToExclude.ids.length,
  }};
}

function beforeImages(db, spec) {
  const inList = values => values.map(() => '?').join(', ');
  return {
    aliases: spec.aliases.map(alias => db.prepare('SELECT * FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?').get(alias.provider, alias.providerPlayerId, spec.season)),
    lines: db.prepare(`SELECT * FROM player_game_lines WHERE player_id = ? AND game_id IN (${inList(spec.linesToSplit)})`).all(spec.keepPlayerId, ...spec.linesToSplit.map(line => line.gameId)),
    injuryReports: db.prepare('SELECT * FROM player_injury_reports WHERE provider_player_id = ? AND canonical_player_id = ?').all(spec.injuryProviderPlayerId, spec.keepPlayerId),
    evidence: db.prepare('SELECT * FROM player_availability_evidence WHERE player_id = ? AND payload_json LIKE ?').all(spec.keepPlayerId, evidenceMatch(spec)),
    forecasts: db.prepare(`SELECT * FROM player_predictions WHERE id IN (${inList([...spec.forecastsToSplit, ...spec.forecastsToExclude.ids])})`).all(...spec.forecastsToSplit, ...spec.forecastsToExclude.ids),
  };
}

function applyIdentityRepair(db, spec, {now = new Date().toISOString()} = {}) {
  db.exec('BEGIN IMMEDIATE');
  let plan;
  let before;
  try {
    plan = planIdentityRepair(db, spec);
    if (plan.status === 'already-applied') {
      db.exec('ROLLBACK');
      return {status: 'already-applied', changes: null, before: null};
    }
    before = beforeImages(db, spec);
    for (const alias of spec.aliases) {
      db.prepare(`UPDATE player_aliases SET canonical_player_id = ?, resolution = 'reviewed', confidence = 1
        WHERE provider = ? AND provider_player_id = ? AND season = ?`).run(spec.splitPlayerId, alias.provider, alias.providerPlayerId, spec.season);
    }
    for (const line of spec.linesToSplit) {
      db.prepare('UPDATE player_game_lines SET player_id = ?, updated_at = ? WHERE game_id = ? AND player_id = ?').run(spec.splitPlayerId, now, line.gameId, spec.keepPlayerId);
    }
    const insertLine = db.prepare(`INSERT INTO player_game_lines (${LINE_COLUMNS.join(', ')}) VALUES (${LINE_COLUMNS.map(() => '?').join(', ')})`);
    for (const row of spec.linesToRestore) {
      insertLine.run(...LINE_COLUMNS.map(column => (column === 'player_id' ? spec.keepPlayerId : column === 'updated_at' ? now : row[column] ?? null)));
    }
    db.prepare('UPDATE player_injury_reports SET canonical_player_id = ? WHERE provider_player_id = ? AND canonical_player_id = ?').run(spec.splitPlayerId, spec.injuryProviderPlayerId, spec.keepPlayerId);
    db.prepare('UPDATE player_availability_evidence SET player_id = ? WHERE player_id = ? AND payload_json LIKE ?').run(spec.splitPlayerId, spec.keepPlayerId, evidenceMatch(spec));
    for (const id of spec.forecastsToSplit) {
      db.prepare("UPDATE player_predictions SET player_id = ?, feature_snapshot_json = json_set(feature_snapshot_json, '$.playerId', ?) WHERE id = ? AND player_id = ?")
        .run(spec.splitPlayerId, spec.splitPlayerId, id, spec.keepPlayerId);
    }
    const insertForecast = db.prepare(`INSERT INTO player_predictions (${FORECAST_COLUMNS.join(', ')}) VALUES (${FORECAST_COLUMNS.map(() => '?').join(', ')})`);
    for (const row of spec.forecastsToRestore) {
      const snapshot = JSON.stringify({...JSON.parse(row.feature_snapshot_json), playerId: spec.keepPlayerId});
      insertForecast.run(...FORECAST_COLUMNS.map(column => (column === 'player_id' ? spec.keepPlayerId : column === 'feature_snapshot_json' ? snapshot : row[column] ?? null)));
    }
    for (const id of spec.forecastsToExclude.ids) {
      db.prepare('UPDATE player_predictions SET excluded_reason = ? WHERE id = ? AND player_id = ?').run(spec.forecastsToExclude.reason, id, spec.keepPlayerId);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  // Derived state, regenerated after the commit: public names, the read model, and settlement of
  // forecasts whose lines just changed (re-settled because each line's updated_at is newer).
  refreshPreferredNames(db, {season: spec.season});
  rebuildCurrentBasketballDataset(db, {season: spec.season, now});
  settlePredictions(db, {now});
  return {status: 'applied', changes: plan.changes, before};
}

module.exports = {planIdentityRepair, applyIdentityRepair};
