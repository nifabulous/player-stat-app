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

// keep is the surviving club. A name plus a country (null when the club has none) must identify exactly one team.
// The first fifteen were found by name, the rest by a name-free scan of match twins. The survivor has more source
// identities, then the fuller name; Leeds and Willem II keep the short name (equal identities, equal or more matches).
// The choice only decides which name is displayed. A survivor with no country takes the duplicate's.
// Held, not listed: Feyenoord and Feyenoord Rotterdam. They are one club (208 twinned matches), but the two copies of the
// 2023/24 Europa League playoff second leg against Roma disagree on the score (1-1 and 5-3), so the pair fails the
// evidence check until that score is reconciled.
const club = (keep, drop, country, dropCountry = country) => ({keep, drop, country, dropCountry});
const DUPLICATE_CLUB_MERGES = [
  club('Mainz 05', 'Mainz', 'Germany'),
  club('Mönchengladbach', 'B. Monchengladbach', 'Germany'),
  club('Hertha BSC', 'Hertha Berlin', 'Germany'),
  club('Schalke 04', 'Schalke', 'Germany'),
  club('Arminia', 'Arminia Bielefeld', 'Germany'),
  club('Ajax', 'Ajax Amsterdam', 'Netherlands'),
  club('Twente', 'FC Twente Enschede', 'Netherlands'),
  club('Vitesse', 'Vitesse Arnhem', 'Netherlands'),
  club('Heracles Almelo', 'Heracles', 'Netherlands'),
  club('RKC Waalwijk', 'Waalwijk', 'Netherlands'),
  club('PEC Zwolle', 'Zwolle', 'Netherlands'),
  club('Willem II', 'Willem II Tilburg', 'Netherlands'),
  club('Fortuna Sittardia Combinatie', 'Sittard', 'Netherlands'),
  club('PSV Eindhoven', 'PSV', null),
  club('Leeds', 'Leeds United', 'England'),
  club('Leicester City', 'Leicester', 'England'),
  club('Hellas Verona', 'Verona', 'Italy'),
  club('Roma', 'AS Roma', 'Italy', null),
  club('Internazionale', 'Inter', 'Italy', null),
  club('Saint-Étienne', 'St Etienne', 'France'),
  club('Lyon', 'Lyon (Fra)', 'France', null),
  club('Paris Saint-Germain', 'PSG', 'France', null),
  club('Athletic Club', 'Ath Bilbao', 'Spain'),
  club('Atlético Madrid', 'Atl. Madrid', 'Spain', null),
  club('Real Betis', 'Betis', 'Spain', null),
  club('Celtic', 'Celtic (Sco)', null),
  club('Sturm Graz', 'Sturm Graz (Aut)', null),
  club('Red Bull Salzburg', 'Salzburg', null, 'Austria'),
  club('Rapid Wien', 'SK Rapid', null, 'Austria'),
];

// Evidence thresholds. A season counts when both clubs have finished matches in it. The smaller club's finished
// matches must be at least this share twinned, and the pair needs this many twinned matches overall.
const MIN_TWIN_SHARE = 0.8;
const MIN_TWINS = 30;

function resolveTeam(db, name, country) {
  const rows = db.prepare('SELECT id, name, country FROM football_teams WHERE name = ? AND country IS ?').all(name, country);
  if (rows.length > 1) throw new Error(`club "${name}" (${country}) is ambiguous: ${rows.length} teams`);
  return rows[0] || null;
}

const DAY_MS = 864e5;

// A score is complete (both sides), absent (neither) or partial (one side). Partial data is never trusted as evidence
// and never pairs with anything.
function scoreState(row) {
  const home = row.homeScore !== null;
  const away = row.awayScore !== null;
  if (home && away) return 'scored';
  return home || away ? 'partial' : 'none';
}

function scoresCompatible(d, k) {
  const states = [scoreState(d), scoreState(k)];
  if (states.includes('partial')) return false;
  return states.includes('none') || (d.homeScore === k.homeScore && d.awayScore === k.awayScore);
}

// Pairs each match of the duplicate club with its twin of the surviving club, one to one. A twin is a match in the
// same season, on the same side, within a day, with a compatible score (equal when both are scored). A match with
// several candidates, or a candidate claimed by several matches, is ambiguous. The opponents must be the same club,
// or two copies of one club that this same list merges: it is never paired and blocks the
// merge. Only these validated cross-club pairs are ever merged, so two nearby matches of one club are never collapsed.
function pairTwins(db, keepId, dropId, canonical = (id) => id) {
  const load = (teamId) => db.prepare(`SELECT id, season_id AS seasonId, match_date AS matchDate, home_team_id AS home, away_team_id AS away,
      home_score AS homeScore, away_score AS awayScore FROM football_matches WHERE home_team_id = ? OR away_team_id = ?`).all(teamId, teamId);
  const opponent = (row, teamId) => (row.home === teamId ? row.away : row.home);
  const keepRows = load(keepId);
  const candidatesOf = new Map();
  const claims = new Map();
  const dropRows = load(dropId);
  for (const d of dropRows) {
    const candidates = keepRows.filter(k => k.seasonId === d.seasonId && (d.home === dropId) === (k.home === keepId)
      && Math.abs(Date.parse(k.matchDate) - Date.parse(d.matchDate)) <= DAY_MS && scoresCompatible(d, k)
      && canonical(opponent(k, keepId)) === canonical(opponent(d, dropId)));
    candidatesOf.set(d.id, candidates);
    for (const k of candidates) claims.set(k.id, (claims.get(k.id) || 0) + 1);
  }
  const pairs = [];
  const ambiguous = [];
  for (const d of dropRows) {
    const candidates = candidatesOf.get(d.id);
    if (!candidates.length) continue;
    if (candidates.length === 1 && claims.get(candidates[0].id) === 1) pairs.push({drop: d, keep: candidates[0]});
    else ambiguous.push(d.id);
  }
  return {pairs, ambiguous, dropRows, keepRows};
}

function seasonTwinStats(db, keepId, dropId, canonical) {
  const {pairs, ambiguous, dropRows, keepRows} = pairTwins(db, keepId, dropId, canonical);
  const finished = rows => rows.filter(row => scoreState(row) === 'scored');
  const countBySeason = rows => finished(rows).reduce((map, row) => map.set(row.seasonId, (map.get(row.seasonId) || 0) + 1), new Map());
  const dropCounts = countBySeason(dropRows);
  const keepCounts = countBySeason(keepRows);
  const ambiguousBySeason = ambiguous.reduce((map, id) => {
    const seasonId = dropRows.find(row => row.id === id).seasonId;
    return map.set(seasonId, (map.get(seasonId) || 0) + 1);
  }, new Map());
  const scoredTwins = pairs.filter(pair => scoreState(pair.drop) === 'scored' && scoreState(pair.keep) === 'scored');
  const seasons = [];
  for (const [seasonId, dropMatches] of dropCounts) {
    if (!keepCounts.has(seasonId)) continue;
    seasons.push({seasonId, dropMatches, keepMatches: keepCounts.get(seasonId),
      twins: scoredTwins.filter(pair => pair.drop.seasonId === seasonId).length, ambiguous: ambiguousBySeason.get(seasonId) || 0});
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

// Maps each duplicate club in the list to its survivor, so opponents that are themselves split clubs compare equal.
function canonicalClubs(db, merges) {
  const survivorOf = new Map();
  for (const merge of merges) {
    const keep = resolveTeam(db, merge.keep, merge.country);
    const drop = resolveTeam(db, merge.drop, merge.dropCountry);
    if (keep && drop) survivorOf.set(drop.id, keep.id);
  }
  return (id) => survivorOf.get(id) || id;
}

function planTeamMerges(db, merges = DUPLICATE_CLUB_MERGES) {
  const canonical = canonicalClubs(db, merges);
  return merges.map(merge => {
    const keep = resolveTeam(db, merge.keep, merge.country);
    const drop = resolveTeam(db, merge.drop, merge.dropCountry);
    if (!keep && !drop) return {...merge, status: 'missing', problems: ['neither club exists']};
    if (!drop) return {...merge, status: 'already-merged', problems: []};
    if (!keep) return {...merge, status: 'blocked', problems: [`surviving club "${merge.keep}" does not exist`]};
    const problems = [];
    const seasons = seasonTwinStats(db, keep.id, drop.id, canonical);
    const twins = seasons.reduce((sum, season) => sum + season.twins, 0);
    if (twins < MIN_TWINS) problems.push(`only ${twins} twinned matches, need ${MIN_TWINS}`);
    const ambiguous = pairTwins(db, keep.id, drop.id, canonical).ambiguous.length;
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
    return {...merge, status: problems.length ? 'blocked' : 'ready', keepId: keep.id, dropId: drop.id, dropCountryValue: drop.country, twins, seasons: seasons.length,
      keepRows: countRows(db, keep.id), dropRows: countRows(db, drop.id), problems};
  });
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

// Predictions, quotes and odds keep their original rows and timestamps. They are re-pointed, never copied, so a
// collision on the unique key aborts the merge instead of silently dropping a stored price or prediction.
function repointProtectedRows(db, fromId, intoId) {
  for (const table of ['football_predictions', 'football_market_quotes', 'football_match_odds']) {
    db.prepare(`UPDATE ${table} SET match_id = ? WHERE match_id = ?`).run(intoId, fromId);
  }
}

function matchRow(db, id) {
  return db.prepare(`SELECT id, kickoff_time AS kickoffTime, status FROM football_matches WHERE id = ?`).get(id);
}

function mergeTwinPairs(db, pairs) {
  for (const pair of pairs) {
    const [keeper, duplicate] = pickKeeper(db, [matchRow(db, pair.keep.id), matchRow(db, pair.drop.id)]);
    repointProtectedRows(db, duplicate.id, keeper.id);
    moveDependentRows(db, 'football_match_team_stats', duplicate.id, keeper.id);
    db.prepare('UPDATE football_source_matches SET previous_match_id = ? WHERE previous_match_id = ?').run(keeper.id, duplicate.id);
    mergeCanonicalMatches(db, duplicate.id, keeper.id);
    recomputeMatch(db, keeper.id);
  }
  return pairs.length;
}

function mergeOne(db, plan, canonical) {
  const {keepId, dropId} = plan;
  const dropMatchesBefore = countRows(db, dropId).matches;
  // Pair the twins before the remap, while the two clubs can still be told apart.
  const {pairs, ambiguous} = pairTwins(db, keepId, dropId, canonical);
  if (ambiguous.length) throw new Error(`nothing was changed; ${plan.drop}: ${ambiguous.length} matches have several possible twins`);
  db.prepare("UPDATE football_source_ids SET entity_id = ? WHERE kind = 'team' AND entity_id = ?").run(keepId, dropId);
  db.prepare('UPDATE football_team_aliases SET entity_team_id = ? WHERE entity_team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_player_lines SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_lineups SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_match_team_stats SET team_id = ? WHERE team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_matches SET home_team_id = ? WHERE home_team_id = ?').run(keepId, dropId);
  db.prepare('UPDATE football_matches SET away_team_id = ? WHERE away_team_id = ?').run(keepId, dropId);
  const mergedMatches = mergeTwinPairs(db, pairs);
  db.prepare('UPDATE football_teams SET country = COALESCE(country, ?) WHERE id = ?').run(plan.dropCountryValue, keepId);
  db.prepare('DELETE FROM football_teams WHERE id = ?').run(dropId);
  return {keep: plan.keep, drop: plan.drop, movedMatches: dropMatchesBefore, mergedMatches};
}

// Every canonical match group that shares season, date and both sides, with its size.
function duplicateMatchGroups(db) {
  const groups = new Map();
  for (const row of db.prepare(`SELECT season_id AS seasonId, match_date AS matchDate, home_team_id AS home, away_team_id AS away, COUNT(*) AS n
      FROM football_matches GROUP BY season_id, match_date, home_team_id, away_team_id HAVING COUNT(*) > 1`).all()) {
    groups.set(`${row.seasonId}|${row.matchDate}|${row.home}|${row.away}`, row.n);
  }
  return groups;
}

// A duplicate group may only remain if it was already there, unchanged or smaller. A merge never adds a group or
// grows one, even when the number of groups stays the same.
function assertNoNewDuplicates(before, after) {
  for (const [key, size] of after) {
    if ((before.get(key) || 0) < size) throw new Error(`nothing was changed; the merge left a duplicate match group of ${size} (${key}) that was not there before`);
  }
}

// All or nothing. A pair that fails its evidence check, a score disagreement or a unique-key collision rolls the
// whole run back so a run never leaves some clubs merged and others half done.
function applyTeamMergesAtomically(db, merges = DUPLICATE_CLUB_MERGES) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const plans = planTeamMerges(db, merges);
    const blocked = plans.filter(plan => plan.status === 'blocked' || plan.status === 'missing');
    if (blocked.length) throw new Error(`nothing was changed; ${blocked.length} merges are blocked, first: ${blocked[0].drop} into ${blocked[0].keep}: ${blocked[0].problems.join('; ')}`);
    const duplicatesBefore = duplicateMatchGroups(db);
    const canonical = canonicalClubs(db, merges);
    const results = plans.filter(plan => plan.status === 'ready').map(plan => mergeOne(db, plan, canonical));
    const stray = db.prepare('PRAGMA foreign_key_check').all();
    if (stray.length) throw new Error(`nothing was changed; foreign key check found ${stray.length} problems after the merge`);
    assertNoNewDuplicates(duplicatesBefore, duplicateMatchGroups(db));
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

module.exports = {DUPLICATE_CLUB_MERGES, pairTwins, planTeamMerges, applyTeamMergesAtomically, MIN_TWINS, MIN_TWIN_SHARE};
