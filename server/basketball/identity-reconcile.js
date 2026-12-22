'use strict';

// Read-only identity integrity report for basketball teams, fixtures, and players.
// Surfaces duplicate canonical teams (e.g. "LA Clippers" vs "Los Angeles Clippers"),
// duplicate fixtures across providers within a 6-hour tipoff window, quarantined
// ambiguous fixtures with conflicting scores or statuses, and duplicate players.

const {normalizeTeamName, teamNamesMatch} = require('./team-matching');

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

function normalizePlayerKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findDuplicateTeams(db, {league = 'NBA'} = {}) {
  const rows = db.prepare(`SELECT id, name, active
    FROM canonical_teams
    WHERE sport = 'basketball' AND league = ?
    ORDER BY name ASC, id ASC`).all(league);
  const byKey = new Map();
  for (const row of rows) {
    const key = normalizeTeamName(row.name, {league});
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(row);
  }
  const duplicates = [];
  for (const [normalizedName, teams] of byKey.entries()) {
    if (teams.length > 1) {
      duplicates.push({normalizedName, count: teams.length, teams});
    }
  }
  return duplicates;
}

function findDuplicateGames(db, {league = 'NBA', season = '2026/27'} = {}) {
  const rows = db.prepare(`SELECT g.id, g.scheduled_at AS scheduledAt, g.status,
      g.home_team_id AS homeTeamId, ht.name AS homeName,
      g.away_team_id AS awayTeamId, at.name AS awayName,
      g.home_score AS homeScore, g.away_score AS awayScore,
      g.selected_source AS selectedSource
    FROM games g
    JOIN canonical_teams ht ON ht.id = g.home_team_id
    JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ?
    ORDER BY g.scheduled_at ASC, g.id ASC`).all(league, season);

  // Evaluate direct matching pairs strictly within the 6-hour window so
  // overlapping pairs (e.g. 00:00-05:00 and 05:00-10:00) are both reported
  // without transitively merging 00:00 and 10:00 into one 10-hour cluster.
  const pairs = [];
  const pairCountByGame = new Map();
  for (let i = 0; i < rows.length; i += 1) {
    const base = rows[i];
    const baseMs = Date.parse(base.scheduledAt);
    if (!Number.isFinite(baseMs)) continue;
    for (let j = i + 1; j < rows.length; j += 1) {
      const other = rows[j];
      const otherMs = Date.parse(other.scheduledAt);
      if (!Number.isFinite(otherMs)) continue;
      if (otherMs - baseMs > SIX_HOURS_MS) break;
      if (teamNamesMatch(base.homeName, other.homeName, {league})
        && teamNamesMatch(base.awayName, other.awayName, {league})) {
        pairs.push([base, other]);
        pairCountByGame.set(base.id, (pairCountByGame.get(base.id) || 0) + 1);
        pairCountByGame.set(other.id, (pairCountByGame.get(other.id) || 0) + 1);
      }
    }
  }

  const duplicateGroups = [];
  const quarantined = [];

  for (const cluster of pairs) {
    const base = cluster[0];
    const statuses = new Set(cluster.map(item => item.status));
    const scored = cluster.filter(item => item.homeScore !== null && item.awayScore !== null);
    const scoreKeys = new Set(scored.map(item => `${item.homeScore}-${item.awayScore}`));
    const overlapping = cluster.some(item => (pairCountByGame.get(item.id) || 0) > 1);
    const hasConflict = statuses.size > 1 || scoreKeys.size > 1 || overlapping;
    const entry = {
      matchup: `${base.homeName} vs ${base.awayName}`,
      scheduledAt: base.scheduledAt,
      count: cluster.length,
      hasConflict,
      reason: hasConflict
        ? (scoreKeys.size > 1 ? 'conflicting-scores' : statuses.size > 1 ? 'conflicting-statuses' : 'overlapping-candidates')
        : 'identical-fixture-duplicate',
      games: cluster,
    };
    duplicateGroups.push(entry);
    if (hasConflict) quarantined.push(entry);
  }
  return {duplicateGroups, quarantined};
}

function findDuplicatePlayers(db) {
  const rows = db.prepare(`SELECT id, display_name AS displayName, preferred_name AS preferredName
    FROM canonical_players
    WHERE sport = 'basketball'
    ORDER BY display_name ASC, id ASC`).all();
  const byKey = new Map();
  for (const row of rows) {
    const key = normalizePlayerKey(row.preferredName || row.displayName);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(row);
  }
  const duplicates = [];
  for (const [normalizedName, players] of byKey.entries()) {
    if (players.length > 1) {
      duplicates.push({normalizedName, count: players.length, players});
    }
  }
  return duplicates;
}

function buildBasketballIdentityReport(db, {league = 'NBA', season = '2026/27'} = {}) {
  const duplicateTeams = findDuplicateTeams(db, {league});
  const {duplicateGroups, quarantined} = findDuplicateGames(db, {league, season});
  const duplicatePlayers = findDuplicatePlayers(db);
  return {
    sport: 'basketball',
    league,
    season,
    summary: {
      duplicateTeamGroups: duplicateTeams.length,
      duplicateGameGroups: duplicateGroups.length,
      quarantinedGameGroups: quarantined.length,
      duplicatePlayerGroups: duplicatePlayers.length,
    },
    duplicateTeams,
    duplicateGames: duplicateGroups,
    quarantinedGames: quarantined,
    duplicatePlayers,
  };
}

module.exports = {
  buildBasketballIdentityReport,
  findDuplicateGames,
  findDuplicatePlayers,
  findDuplicateTeams,
  normalizePlayerKey,
};
