'use strict';

// Merges clubs that were stored twice (F01 finding 15). Early imports created one entity per source naming, for
// example "Mainz" from Flashscore and "Mainz 05" from FBref, so the same fixtures exist under both clubs.
//
// This is a reviewed merge from an explicit list, never a name heuristic. Each pair must also pass an evidence
// check: in the seasons where both clubs have matches, nearly every match of one has a twin of the other with the
// same score on the same side within a day. Moving rows is mechanical; the checks below are what make it safe.
//
// plan* only reads. apply* writes and must run against a backed-up database.

const {recomputeMatch, mergeCanonicalMatches, moveDependentRows} = require('./football-match-linking');

// keep is the surviving club. Name plus country must identify exactly one team.
const DUPLICATE_CLUB_MERGES = [
  {keep: 'Mainz 05', drop: 'Mainz', country: 'Germany'},
  {keep: 'Mönchengladbach', drop: 'B. Monchengladbach', country: 'Germany'},
  {keep: 'Hertha BSC', drop: 'Hertha Berlin', country: 'Germany'},
  {keep: 'Schalke 04', drop: 'Schalke', country: 'Germany'},
  {keep: 'Ajax', drop: 'Ajax Amsterdam', country: 'Netherlands'},
  {keep: 'Twente', drop: 'FC Twente Enschede', country: 'Netherlands'},
  {keep: 'Vitesse', drop: 'Vitesse Arnhem', country: 'Netherlands'},
  {keep: 'Heracles Almelo', drop: 'Heracles', country: 'Netherlands'},
  {keep: 'RKC Waalwijk', drop: 'Waalwijk', country: 'Netherlands'},
  {keep: 'PEC Zwolle', drop: 'Zwolle', country: 'Netherlands'},
  {keep: 'Willem II', drop: 'Willem II Tilburg', country: 'Netherlands'},
  {keep: 'Leeds', drop: 'Leeds United', country: 'England'},
  {keep: 'Leicester City', drop: 'Leicester', country: 'England'},
  {keep: 'Hellas Verona', drop: 'Verona', country: 'Italy'},
  {keep: 'Saint-Étienne', drop: 'St Etienne', country: 'France'},
];

// Evidence thresholds. A season counts when both clubs have finished matches in it. The smaller club's finished
// matches must be at least this share twinned, and the pair needs this many twinned matches overall.
const MIN_TWIN_SHARE = 0.8;
const MIN_TWINS = 30;

function resolveTeam(db, name, country) {
  const rows = db.prepare('SELECT id, name, country FROM football_teams WHERE name = ? AND country = ?').all(name, country);
  if (rows.length > 1) throw new Error(`club "${name}" (${country}) is ambiguous: ${rows.length} teams`);
  return rows[0] || null;
}

// One-to-one pairing per season. A dropped-club match twins a surviving-club match only when each is the other's
// single candidate (same side, same score, within a day). A match with several candidates, or a candidate claimed by
// several matches, is ambiguous: it is never counted as evidence and blocks the pair.
function seasonTwinStats(db, keepId, dropId) {
  const finished = (teamId) => db.prepare(`SELECT id, season_id AS seasonId, match_date AS matchDate, home_team_id AS home,
      home_score AS homeScore, away_score AS awayScore FROM football_matches
    WHERE (home_team_id = ? OR away_team_id = ?) AND home_score IS NOT NULL`).all(teamId, teamId);
  const bySeason = (rows) => rows.reduce((map, row) => map.set(row.seasonId, [...(map.get(row.seasonId) || []), row]), new Map());
  const keepBySeason = bySeason(finished(keepId));
  const seasons = [];
  for (const [seasonId, dropRows] of bySeason(finished(dropId))) {
    const keepRows = keepBySeason.get(seasonId);
    if (!keepRows) continue;
    const claims = new Map();
    let ambiguous = 0;
    const candidatesOf = dropRows.map(d => keepRows.filter(k => (d.home === dropId) === (k.home === keepId)
      && k.homeScore === d.homeScore && k.awayScore === d.awayScore
      && Math.abs(Date.parse(k.matchDate) - Date.parse(d.matchDate)) <= 864e5));
    for (const candidates of candidatesOf) for (const k of candidates) claims.set(k.id, (claims.get(k.id) || 0) + 1);
    let twins = 0;
    for (const candidates of candidatesOf) {
      if (candidates.length === 0) continue;
      if (candidates.length === 1 && claims.get(candidates[0].id) === 1) twins += 1; else ambiguous += 1;
    }
    seasons.push({seasonId, dropMatches: dropRows.length, keepMatches: keepRows.length, twins, ambiguous});
  }
  return seasons;
}

function sourceIdConflicts(db, keepId, dropId) {
  return db.prepare(`SELECT a.source FROM football_source_ids a JOIN football_source_ids b
      ON b.source = a.source AND b.kind = 'team' WHERE a.kind = 'team' AND a.entity_id = ? AND b.entity_id = ?`).all(keepId, dropId).map(row => row.source);
}

function countRows(db, teamId) {
  const matches = db.prepare('SELECT COUNT(*) AS n FROM football_matches WHERE home_team_id = ? OR away_team_id = ?').get(teamId, teamId).n;
  const lines = db.prepare('SELECT COUNT(*) AS n FROM football_player_lines WHERE team_id = ?').get(teamId).n;
  return {matches, lines};
}

function planTeamMerges(db, merges = DUPLICATE_CLUB_MERGES) {
  return merges.map(merge => {
    const keep = resolveTeam(db, merge.keep, merge.country);
    const drop = resolveTeam(db, merge.drop, merge.country);
    if (!keep && !drop) return {...merge, status: 'missing', problems: ['neither club exists']};
    if (!drop) return {...merge, status: 'already-merged', problems: []};
    if (!keep) return {...merge, status: 'blocked', problems: [`surviving club "${merge.keep}" does not exist`]};
    const problems = [];
    const seasons = seasonTwinStats(db, keep.id, drop.id);
    const twins = seasons.reduce((sum, season) => sum + season.twins, 0);
    if (twins < MIN_TWINS) problems.push(`only ${twins} twinned matches, need ${MIN_TWINS}`);
    const ambiguous = seasons.reduce((sum, season) => sum + season.ambiguous, 0);
    if (ambiguous) problems.push(`${ambiguous} matches have several possible twins`);
    for (const season of seasons) {
      const smaller = Math.min(season.dropMatches, season.keepMatches);
      if (season.twins < Math.ceil(smaller * MIN_TWIN_SHARE)) {
        problems.push(`season ${season.seasonId}: ${season.twins} of ${smaller} matches twinned`);
      }
    }
    const shared = sourceIdConflicts(db, keep.id, drop.id);
    if (shared.length) problems.push(`both clubs have a ${shared.join(', ')} source id`);
    const playEachOther = db.prepare(`SELECT COUNT(*) AS n FROM football_matches
      WHERE (home_team_id = ? AND away_team_id = ?) OR (home_team_id = ? AND away_team_id = ?)`).get(keep.id, drop.id, drop.id, keep.id).n;
    if (playEachOther) problems.push('the two clubs have a match against each other');
    return {...merge, status: problems.length ? 'blocked' : 'ready', keepId: keep.id, dropId: drop.id, twins, seasons: seasons.length,
      keepRows: countRows(db, keep.id), dropRows: countRows(db, drop.id), problems};
  });
}

// Twin matches after the remap: same season and sides, dates within a day. A group must be exactly two matches. A
// larger group (a chain of adjacent dates, or several candidates) is ambiguous and aborts the merge rather than
// collapsing fixtures that may be distinct.
function twinGroups(db, teamId) {
  const rows = db.prepare(`SELECT id, season_id AS seasonId, match_date AS matchDate, home_team_id AS home, away_team_id AS away,
      home_score AS homeScore, away_score AS awayScore, kickoff_time AS kickoffTime, status
    FROM football_matches WHERE home_team_id = ? OR away_team_id = ? ORDER BY season_id, home_team_id, away_team_id, match_date, id`).all(teamId, teamId);
  const groups = [];
  let current = null;
  for (const row of rows) {
    const sameSides = current && current.seasonId === row.seasonId && current.home === row.home && current.away === row.away;
    const adjacent = sameSides && Math.abs(Date.parse(row.matchDate) - Date.parse(current.last)) <= 864e5;
    if (adjacent) { current.rows.push(row); current.last = row.matchDate; continue; }
    current = {seasonId: row.seasonId, home: row.home, away: row.away, last: row.matchDate, rows: [row]};
    groups.push(current);
  }
  const twins = groups.filter(group => group.rows.length > 1);
  const ambiguous = twins.find(group => group.rows.length > 2);
  if (ambiguous) {
    throw new Error(`nothing was changed; ${ambiguous.rows.length} matches of one fixture group in season ${ambiguous.seasonId} within a day of each other: ${ambiguous.rows.map(row => row.id).join(', ')}`);
  }
  return twins;
}

function protectedRowCount(db, matchId) {
  return ['football_predictions', 'football_market_quotes', 'football_match_odds']
    .reduce((sum, table) => sum + db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE match_id = ?`).get(matchId).n, 0);
}

function pickKeeper(db, rows) {
  const scored = rows.map(row => ({...row,
    protectedRows: protectedRowCount(db, row.id),
    sourceCount: db.prepare('SELECT COUNT(*) AS n FROM football_source_matches WHERE match_id = ?').get(row.id).n}));
  scored.sort((a, b) => b.protectedRows - a.protectedRows
    || Number(b.kickoffTime !== null) - Number(a.kickoffTime !== null)
    || Number(b.status === 'finished') - Number(a.status === 'finished')
    || b.sourceCount - a.sourceCount || a.id.localeCompare(b.id));
  return scored;
}

function assertCompatible(keeper, duplicate) {
  const bothScored = keeper.homeScore !== null && keeper.awayScore !== null && duplicate.homeScore !== null && duplicate.awayScore !== null;
  if (bothScored && (keeper.homeScore !== duplicate.homeScore || keeper.awayScore !== duplicate.awayScore)) {
    throw new Error(`matches ${keeper.id} and ${duplicate.id} disagree on the score`);
  }
}

// Predictions, quotes and odds keep their original rows and timestamps. They are re-pointed, never copied, so a
// collision on the unique key aborts the merge instead of silently dropping a stored price or prediction.
function repointProtectedRows(db, fromId, intoId) {
  for (const table of ['football_predictions', 'football_market_quotes', 'football_match_odds']) {
    db.prepare(`UPDATE ${table} SET match_id = ? WHERE match_id = ?`).run(intoId, fromId);
  }
}

function mergeTwinMatches(db, teamId) {
  let merged = 0;
  for (const group of twinGroups(db, teamId)) {
    const [keeper, ...duplicates] = pickKeeper(db, group.rows);
    for (const duplicate of duplicates) {
      assertCompatible(keeper, duplicate);
      repointProtectedRows(db, duplicate.id, keeper.id);
      moveDependentRows(db, 'football_match_team_stats', duplicate.id, keeper.id);
      db.prepare('UPDATE football_source_matches SET previous_match_id = ? WHERE previous_match_id = ?').run(keeper.id, duplicate.id);
      mergeCanonicalMatches(db, duplicate.id, keeper.id);
      merged += 1;
    }
    recomputeMatch(db, keeper.id);
  }
  return merged;
}

function mergeOne(db, plan) {
  const {keepId, dropId} = plan;
  const dropMatchesBefore = countRows(db, dropId).matches;
  db.prepare("UPDATE football_source_ids SET entity_id = ? WHERE kind = 'team' AND entity_id = ?").run(keepId, dropId);
  db.prepare('UPDATE football_team_aliases SET entity_team_id = ? WHERE entity_team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_player_lines SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_lineups SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_match_team_stats SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_matches SET home_team_id = ? WHERE home_team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_matches SET away_team_id = ? WHERE away_team_id = ?').run(keepId, dropId);
  const mergedMatches = mergeTwinMatches(db, keepId);
  db.prepare('DELETE FROM football_teams WHERE id = ?').run(dropId);
  return {keep: plan.keep, drop: plan.drop, movedMatches: dropMatchesBefore, mergedMatches};
}

function duplicateMatchCount(db) {
  return db.prepare(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM football_matches GROUP BY season_id, match_date, home_team_id, away_team_id HAVING COUNT(*) > 1)`).get().n;
}

// All or nothing. A pair that fails its evidence check, a score disagreement or a unique-key collision rolls the
// whole run back so a run never leaves some clubs merged and others half done.
function applyTeamMergesAtomically(db, merges = DUPLICATE_CLUB_MERGES) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const plans = planTeamMerges(db, merges);
    const blocked = plans.filter(plan => plan.status === 'blocked' || plan.status === 'missing');
    if (blocked.length) throw new Error(`nothing was changed; ${blocked.length} merges are blocked, first: ${blocked[0].drop} into ${blocked[0].keep}: ${blocked[0].problems.join('; ')}`);
    const duplicatesBefore = duplicateMatchCount(db);
    const results = plans.filter(plan => plan.status === 'ready').map(plan => mergeOne(db, plan));
    const stray = db.prepare('PRAGMA foreign_key_check').all();
    if (stray.length) throw new Error(`nothing was changed; foreign key check found ${stray.length} problems after the merge`);
    const duplicatesAfter = duplicateMatchCount(db);
    if (duplicatesAfter > duplicatesBefore) throw new Error(`nothing was changed; duplicate canonical matches rose from ${duplicatesBefore} to ${duplicatesAfter}`);
    for (const plan of plans.filter(item => item.status === 'ready')) {
      const left = db.prepare('SELECT COUNT(*) AS n FROM football_matches WHERE home_team_id = ? OR away_team_id = ?').get(plan.dropId, plan.dropId).n;
      if (left) throw new Error(`nothing was changed; ${plan.drop} still has ${left} matches`);
    }
    db.exec('COMMIT');
    return {merged: results, skipped: plans.filter(plan => plan.status === 'already-merged').map(plan => plan.drop)};
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {DUPLICATE_CLUB_MERGES, planTeamMerges, applyTeamMergesAtomically, MIN_TWINS, MIN_TWIN_SHARE};
