'use strict';

// Links a source's teams for one season to global football_teams entities. Scores are never used:
// FBref blobs have none, and same-day same-score fixtures are common. Evidence is the fixture list itself.
//
// 1. Seed: a team whose normalized name equals exactly one unlinked entity team in the season links by name.
// 2. Support: for each unlinked team A and entity team B, count A's matches that have an entity match within
//    plus or minus one day with B on the same side.
// 3. Assign one-to-one, highest support first, when support >= 5 and >= 2x the next candidate on either side.
// 4. Leftovers: no counterpart dates at all means no overlap, so a unique global name match links only when
//    the competition has a country; countryless competitions require a scoped alias or review.

const {shiftDate, teamKey} = require('./football-normalize');
const {resolve, mapSourceId, mapTeamAlias, resolveTeamAlias, createTeam} = require('./football-entities');

const MIN_SUPPORT = 5;
const DOMINANCE = 2;
const MAX_PASSES = 8;

function loadSourceMatches(db, source, seasonId) {
  return db.prepare(`SELECT match_date AS date, neutral_venue AS neutral,
      home_source_team_id AS home, away_source_team_id AS away,
      home_source_team_name AS homeName, away_source_team_name AS awayName
    FROM football_source_matches WHERE source = ? AND season_id = ?`).all(source, seasonId);
}

function loadEntityMatches(db, source, seasonId) {
  return db.prepare(`SELECT m.match_date AS date, m.neutral_venue AS neutral, m.home_team_id AS home, m.away_team_id AS away
    FROM football_matches m WHERE m.season_id = ?
      AND EXISTS (SELECT 1 FROM football_source_matches sm WHERE sm.match_id = m.id AND sm.source <> ?)`)
    .all(seasonId, source);
}

function indexByDate(matches) {
  const index = new Map();
  for (const match of matches) {
    if (!index.has(match.date)) index.set(match.date, []);
    index.get(match.date).push(match);
  }
  return index;
}

function nearby(index, date) {
  return [-1, 0, 1].flatMap(offset => index.get(shiftDate(date, offset)) || []);
}

function counterpartSides(sourceMatch, side, entityMatch) {
  const same = side === 'home' ? [entityMatch.home, entityMatch.away] : [entityMatch.away, entityMatch.home];
  if (!(sourceMatch.neutral || entityMatch.neutral)) return [same];
  return [same, [same[1], same[0]]];
}

function supportFor(teamId, matches, index, mapped, constrained) {
  const support = new Map();
  for (const match of matches) {
    const side = match.home === teamId ? 'home' : 'away';
    const opponentEntity = mapped.get(side === 'home' ? match.away : match.home);
    if (constrained && !opponentEntity) continue;
    const candidates = new Set();
    for (const entityMatch of nearby(index, match.date)) {
      for (const [mine, theirs] of counterpartSides(match, side, entityMatch)) {
        if (constrained && theirs !== opponentEntity) continue;
        candidates.add(mine);
      }
    }
    if (constrained && candidates.size !== 1) continue;
    for (const candidate of candidates) support.set(candidate, (support.get(candidate) || 0) + 1);
  }
  return support;
}

function assign(supports, usedEntities) {
  const pairs = [];
  for (const [a, row] of supports) for (const [b, n] of row) if (!usedEntities.has(b)) pairs.push({a, b, n});
  pairs.sort((x, y) => y.n - x.n || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
  const bestOther = (key, exclude, pick) => pairs.reduce((max, p) => (pick(p) === key && p !== exclude ? Math.max(max, p.n) : max), 0);
  const takenA = new Set();
  const takenB = new Set();
  const accepted = [];
  for (const pair of pairs) {
    if (takenA.has(pair.a) || takenB.has(pair.b) || pair.n < MIN_SUPPORT) continue;
    if (pair.n < DOMINANCE * bestOther(pair.a, pair, p => p.a)) continue;
    if (pair.n < DOMINANCE * bestOther(pair.b, pair, p => p.b)) continue;
    takenA.add(pair.a);
    takenB.add(pair.b);
    accepted.push(pair);
  }
  return accepted;
}

function entityTeams(db) {
  return db.prepare('SELECT id, name, country FROM football_teams').all();
}

function uniqueByKey(teams, name, {country = null, exclude = new Set(), allowNameVariants = false} = {}) {
  const key = teamKey(name);
  if (!key) return null;
  const keys = [key];
  if (allowNameVariants) {
    // Trusted open-data imports sometimes add a legal/club prefix or a numeric suffix that the
    // other source omits. Only accept a variant when it resolves to one global entity; generic
    // teamKey remains the default everywhere else (for example, "Real" is not globally discarded).
    const add = value => { if (value && !keys.includes(value)) keys.push(value); };
    const withoutPrefix = key.replace(/^(deportivo|real|vfb|fsv|borussia|stade|olympique|as|ogc)(?:\s+de)?\s+/, '');
    add(withoutPrefix);
    const withoutNumber = key.replace(/\s+\d{1,2}$/, '');
    add(withoutNumber);
    if (withoutPrefix !== key) add(withoutPrefix.replace(/\s+\d{1,2}$/, ''));
    add(key.replace(/\s+foot$/, ''));
    add(withoutPrefix.replace(/\s+foot$/, ''));
    add(withoutPrefix.replace(/ois$/, ''));
  }
  for (const candidateKey of keys) {
    const hits = teams.filter(team => !exclude.has(team.id) && teamKey(team.name) === candidateKey
      && (!country || !team.country || team.country === country));
    if (hits.length === 1) return hits[0].id;
    if (hits.length > 1) return null;
  }
  return null;
}

function linkSourceTeams(db, {source, seasonId, country = null, now, allowExactCountrylessAliases = false}) {
  const sourceMatches = loadSourceMatches(db, source, seasonId);
  const {competitionId} = db.prepare('SELECT competition_id AS competitionId FROM football_seasons WHERE id = ?').get(seasonId);
  const names = new Map();
  const matchesByTeam = new Map();
  for (const match of sourceMatches) {
    for (const [team, name] of [[match.home, match.homeName], [match.away, match.awayName]]) {
      names.set(team, name);
      if (!matchesByTeam.has(team)) matchesByTeam.set(team, []);
      matchesByTeam.get(team).push(match);
    }
  }
  const mapped = new Map();
  const linked = [];
  const review = [];
  for (const team of matchesByTeam.keys()) {
    const alias = resolveTeamAlias(db, {competitionId, source, sourceTeamId: team});
    const existing = resolve(db, source, 'team', team);
    const entity = alias || existing;
    if (entity) {
      mapped.set(team, entity);
      if (alias && !existing) {
        mapSourceId(db, {source, kind: 'team', sourceId: team, entityId: entity, confidence: 'manual', sourceName: names.get(team), now});
        linked.push({sourceTeamId: team, entityId: entity, confidence: 'manual'});
      }
    }
  }
  const usedEntities = new Set(mapped.values());
  const link = (team, entityId, confidence) => {
    mapSourceId(db, {source, kind: 'team', sourceId: team, entityId, confidence, sourceName: names.get(team), now});
    mapTeamAlias(db, {competitionId, source, sourceTeamId: team, entityTeamId: entityId, confidence, now});
    mapped.set(team, entityId);
    usedEntities.add(entityId);
    linked.push({sourceTeamId: team, entityId, confidence});
  };
  const unmapped = () => [...matchesByTeam.keys()].filter(team => !mapped.has(team)).sort();

  const entityMatches = loadEntityMatches(db, source, seasonId);
  const index = indexByDate(entityMatches);
  if (entityMatches.length) {
    const seasonTeamIds = new Set(entityMatches.flatMap(match => [match.home, match.away]));
    const seasonTeams = entityTeams(db).filter(team => seasonTeamIds.has(team.id));
    for (const team of unmapped()) {
      const hit = uniqueByKey(seasonTeams, names.get(team), {exclude: usedEntities, allowNameVariants: allowExactCountrylessAliases});
      if (hit) link(team, hit, 'name');
    }
    let constrained = true;
    for (let pass = 0; pass < MAX_PASSES && unmapped().length; pass += 1) {
      const supports = new Map(unmapped().map(team => [team, supportFor(team, matchesByTeam.get(team), index, mapped, constrained)]));
      const accepted = assign(supports, usedEntities);
      for (const pair of accepted) link(pair.a, pair.b, 'anchored');
      if (accepted.length) constrained = true;
      else if (constrained) constrained = false;
      else break;
    }
  }

  const allTeams = entityTeams(db);
  const seasonTeamIds = new Set(entityMatches.flatMap(match => [match.home, match.away]));
  for (const team of unmapped()) {
    const hasEvidence = matchesByTeam.get(team).some(match => nearby(index, match.date).length > 0);
    const byNameInSeason = country
      ? uniqueByKey(allTeams.filter(candidate => seasonTeamIds.has(candidate.id)), names.get(team), {country, exclude: usedEntities, allowNameVariants: allowExactCountrylessAliases})
      : null;
    const byName = uniqueByKey(allTeams, names.get(team), {country, exclude: usedEntities, allowNameVariants: allowExactCountrylessAliases});
    if (byNameInSeason) {
      link(team, byNameInSeason, 'name');
    } else if (byName && (country || allowExactCountrylessAliases)) {
      link(team, byName, 'name');
    } else if (!hasEvidence && !(byName && !country)) {
      link(team, createTeam(db, {name: names.get(team), country}), 'exact');
    } else {
      review.push({source, seasonId, sourceTeamId: team, name: names.get(team), reason: country ? 'no unique link in a season another source covers' : 'no competition-scoped alias'});
    }
  }
  return {linked, review};
}

module.exports = {MIN_SUPPORT, DOMINANCE, linkSourceTeams};
