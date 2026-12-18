'use strict';

// One-off data repairs for two football defects found in the F01 audit:
//  1. Legacy Flashscore source_match_id values carry the "flashscore-football-match-" prefix. Current imports
//     write the bare id, so the same fixture was staged twice and became two canonical matches.
//  2. FBref kickoff times are bare local times such as "20:00". They were copied into canonical matches as if
//     they were timestamps.
// Both repairs are idempotent. plan* only reads; apply* writes and must run against a backed-up database.

const {normalizeKickoff} = require('./football-normalize');
const {recomputeMatch, mergeCanonicalMatches, moveDependentRows} = require('./football-match-linking');

const PREFIX = 'flashscore-football-match-';
const DEPENDENT_TABLES = ['football_match_team_stats', 'football_match_odds', 'football_predictions', 'football_market_quotes'];

function prefixedRows(db) {
  return db.prepare(`SELECT p.source_match_id AS legacyId, substr(p.source_match_id, ?) AS bareId, p.match_id AS legacyMatchId,
      q.source_match_id AS twinId, q.match_id AS twinMatchId
    FROM football_source_matches p
    LEFT JOIN football_source_matches q ON q.source = p.source AND q.source_match_id = substr(p.source_match_id, ?)
    WHERE p.source = 'flashscore' AND p.source_match_id LIKE ?`).all(PREFIX.length + 1, PREFIX.length + 1, `${PREFIX}%`);
}

function nonIsoKickoffMatchIds(db) {
  return db.prepare('SELECT id, kickoff_time AS kickoffTime FROM football_matches WHERE kickoff_time IS NOT NULL')
    .all().filter(row => normalizeKickoff(row.kickoffTime) === null).map(row => row.id);
}

function planFootballIntegrityRepairs(db) {
  const rows = prefixedRows(db);
  const twins = rows.filter(row => row.twinId);
  return {
    prefixedSourceMatches: rows.length,
    renameOnly: rows.length - twins.length,
    duplicatePairs: twins.length,
    duplicateCanonicalMatches: twins.filter(row => row.legacyMatchId && row.twinMatchId && row.legacyMatchId !== row.twinMatchId).length,
    nonIsoKickoffMatches: nonIsoKickoffMatchIds(db).length,
  };
}

function repairPrefixedPair(db, row) {
  if (!row.twinId) {
    db.prepare('UPDATE football_source_matches SET source_match_id = ? WHERE source = \'flashscore\' AND source_match_id = ?').run(row.bareId, row.legacyId);
    return 'renamed';
  }
  const keep = row.legacyMatchId;
  const drop = row.twinMatchId;
  if (keep && drop && keep !== drop) {
    for (const table of DEPENDENT_TABLES) moveDependentRows(db, table, drop, keep);
    mergeCanonicalMatches(db, drop, keep);
  } else if (keep && !drop) {
    // The bare twin was never attached. It carries the newer feed data, so it takes over the legacy row's match.
    db.prepare('UPDATE football_source_matches SET match_id = ? WHERE source = \'flashscore\' AND source_match_id = ?').run(keep, row.twinId);
  }
  db.prepare('DELETE FROM football_source_matches WHERE source = \'flashscore\' AND source_match_id = ?').run(row.legacyId);
  const survivor = keep || drop;
  if (survivor) recomputeMatch(db, survivor);
  return 'merged';
}

function applyFootballIntegrityRepairs(db) {
  const result = {renamed: 0, merged: 0, skipped: [], kickoffRecomputed: 0};
  for (const row of prefixedRows(db)) {
    db.exec('SAVEPOINT repair_pair');
    try {
      result[repairPrefixedPair(db, row)] += 1;
      db.exec('RELEASE repair_pair');
    } catch (error) {
      db.exec('ROLLBACK TO repair_pair');
      db.exec('RELEASE repair_pair');
      result.skipped.push({sourceMatchId: row.legacyId, reason: error.message});
    }
  }
  for (const id of nonIsoKickoffMatchIds(db)) {
    recomputeMatch(db, id);
    result.kickoffRecomputed += 1;
  }
  return result;
}

module.exports = {planFootballIntegrityRepairs, applyFootballIntegrityRepairs};
