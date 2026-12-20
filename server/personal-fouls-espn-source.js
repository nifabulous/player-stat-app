'use strict';

const {fetchEspnScheduleBatch} = require('./providers/espn-schedule');
const {coverageReport} = require('./personal-fouls-coverage');

// ESPN lists a game under the US Eastern calendar date of tipoff. Flashscore and
// ESPN disagree on exact start times, so a match is by teams within a window.
const MATCH_WINDOW_MS = 36 * 60 * 60 * 1000;
const EASTERN_DATE = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'});

function easternDate(iso) {
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return null;
  return EASTERN_DATE.format(parsed);
}

function loadMissingGames(db, {season, gameIds = [], limit = null}) {
  const allow = gameIds.length ? new Set(gameIds.map(String)) : null;
  const report = coverageReport(db, {season});
  let missing = report.missingGames.filter(game => game.missingRecords > 0 && (!allow || allow.has(game.gameId)));
  if (limit !== null) missing = missing.slice(0, limit);
  if (!missing.length) return [];
  const teams = db.prepare(`SELECT g.id AS gameId, lower(ht.name) AS home, lower(at.name) AS away
    FROM games g JOIN canonical_teams ht ON ht.id = g.home_team_id JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?`).all(season);
  const names = new Map(teams.map(row => [row.gameId, row]));
  return missing.map(game => ({...game, ...(names.get(game.gameId) || {})})).filter(game => game.home && game.away);
}

function matchProviderGames(missing, batches) {
  const byTeams = new Map();
  for (const game of missing) {
    const key = `${game.home}|${game.away}`;
    if (!byTeams.has(key)) byTeams.set(key, []);
    byTeams.get(key).push(game);
  }
  const claimed = new Set();
  const matched = [];
  let unmatched = 0;
  for (const batch of batches) {
    const teamNames = new Map((batch.teams || []).map(team => [String(team.providerTeamId), String(team.name || '').toLowerCase()]));
    for (const game of batch.games || []) {
      const key = `${teamNames.get(String(game.homeProviderTeamId))}|${teamNames.get(String(game.awayProviderTeamId))}`;
      const tipoff = Date.parse(game.scheduledAt);
      const candidates = (byTeams.get(key) || []).filter(item => !claimed.has(item.gameId)
        && Math.abs(Date.parse(item.scheduledAt) - tipoff) <= MATCH_WINDOW_MS);
      candidates.sort((a, b) => Math.abs(Date.parse(a.scheduledAt) - tipoff) - Math.abs(Date.parse(b.scheduledAt) - tipoff));
      const target = candidates[0];
      if (!target) { unmatched += 1; continue; }
      claimed.add(target.gameId);
      matched.push({...game, canonicalGameId: target.gameId, homeTeamName: teamNames.get(String(game.homeProviderTeamId)), awayTeamName: teamNames.get(String(game.awayProviderTeamId))});
    }
  }
  return {matched, unmatchedProviderGames: unmatched, unmatchedCanonicalGames: missing.length - claimed.size};
}

/**
 * Fetches ESPN box scores for completed games that lack personal fouls and maps
 * them onto canonical game ids. Nothing is written; callers apply the rows.
 */
async function fetchEspnPersonalFoulBatch({db, season = '2026/27', now = new Date().toISOString(), gameIds = [], limit = null,
  fetchImpl = globalThis.fetch, fetchBatch = fetchEspnScheduleBatch} = {}) {
  const missing = loadMissingGames(db, {season, gameIds, limit});
  const dates = [...new Set(missing.map(game => easternDate(game.scheduledAt)).filter(Boolean))].sort();
  const batches = [];
  for (const startDate of dates) {
    batches.push(await fetchBatch({fetchImpl, season: season.slice(0, 4), startDate, days: 1, lookbackDays: 0, now}));
  }
  const {matched, unmatchedProviderGames, unmatchedCanonicalGames} = matchProviderGames(missing, batches);
  const teams = [...new Map(batches.flatMap(batch => batch.teams || []).map(team => [String(team.providerTeamId), team])).values()];
  return {
    provider: 'espn-schedule', season, fetchedAt: now, teams, games: matched,
    summary: {gamesMissingPersonalFouls: missing.length, datesFetched: dates.length, matchedGames: matched.length, unmatchedProviderGames, unmatchedCanonicalGames},
  };
}

module.exports = {easternDate, fetchEspnPersonalFoulBatch, matchProviderGames};
