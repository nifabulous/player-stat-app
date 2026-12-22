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
    const key = normalizeTeamName(row.name);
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

  const visited = new Set();
  const duplicateGroups = [];
  const quarantined = [];

  for (let i = 0; i < rows.length; i += 1) {
    const base = rows[i];
    if (visited.has(base.id)) continue;
    const baseMs = Date.parse(base.scheduledAt);
    if (!Number.isFinite(baseMs)) continue;
    const cluster = [base];
    for (let j = i + 1; j < rows.length; j += 1) {
      const other = rows[j];
      if (visited.has(other.id)) continue;
      const otherMs = Date.parse(other.scheduledAt);
      if (!Number.isFinite(otherMs)) continue;
      if (otherMs - baseMs > SIX_HOURS_MS) break;
      if (teamNamesMatch(base.homeName, other.homeName) && teamNamesMatch(base.awayName, other.awayName)) {
        cluster.push(other);
      }
    }
    if (cluster.length > 1) {
      for (const item of cluster) visited.add(item.id);
      const statuses = new Set(cluster.map(item => item.status));
      const scored = cluster.filter(item => item.homeScore !== null && item.awayScore !== null);
      const scoreKeys = new Set(scored.map(item => `${item.homeScore}-${item.awayScore}`));
      const hasConflict = statuses.size > 1 || scoreKeys.size > 1 || cluster.length > 2;
      const entry = {
        matchup: `${base.homeName} vs ${base.awayName}`,
        scheduledAt: base.scheduledAt,
        count: cluster.length,
        hasConflict,
        reason: hasConflict
          ? (scoreKeys.size > 1 ? 'conflicting-scores' : statuses.size > 1 ? 'conflicting-statuses' : 'multiple-candidates')
          : 'identical-fixture-duplicate',
        games: cluster,
      };
      duplicateGroups.push(entry);
      if (hasConflict) quarantined.push(entry);
    }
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
