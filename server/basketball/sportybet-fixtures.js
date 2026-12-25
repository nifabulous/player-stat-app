'use strict';

const {resolveBasketballCompetition} = require('./competitions');
const {resolveBasketballClubAndTeam} = require('./identity');
const {resolveGame} = require('../identity');
const {getTeamAlias, putTeamAlias, putGameSource, startImportRun, finishImportRun} = require('../canonical-store');
const {schoolMatchOptions, teamNamesMatch} = require('./team-matching');

const HINTS = Object.freeze([
  ['EuroLeague', /\beuroleague\b/],
  ['EuroCup', /\beurocup\b/],
  ['WNBA', /\bwnba\b/],
  ['NCAA Division I Men\'s Basketball', /\bncaa\b.*\bmen\b/],
  ['Australian NBL', /(?:australia|australian).*\bnbl\b/],
  ['Chinese Basketball Association', /\bcba\b|\b(?:chinese|china)\s*basketball\s*association\b/],
  ['Spanish Liga ACB', /\bliga\s*acb\b|\bacb\b/],
  ['Turkish Basketball Super League', /\bsuper\s*lig\b|\bturkish\s*bsl\b|\bturkish\s*basketball\s*super\s*league\b/],
  ['German Basketball Bundesliga', /\bbbl\b|\bgerman\s*basketball\s*bundesliga\b/],
  ['Italian Lega Basket Serie A', /\bserie\s*a\b|\blega\s*basket\b/],
  ['French LNB Élite', /\blnb\s*elite\b|\bbetclic\s*elite\b/],
  ['Greek Basketball League', /\b(?:greece|greek|gbl|a1)\b/],
  ['Basketball Champions League', /\b(?:fiba\s*)?champions\s*league\b/],
  ['ABA League', /\bliga\s*aba\b|\baba\s*league\b/],
  ['NBA', /\bnba\b/],
]);

function normalizeTournament(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function normalizeSportyBetSeason(value = '2026/27') {
  const text = String(value || '2026/27').trim();
  if (!/^\d{4}$/.test(text)) return text;
  const year = Number(text);
  return `${text}/${String((year + 1) % 100).padStart(2, '0')}`;
}

function resolveSportyBetCompetition(tournamentName) {
  const text = normalizeTournament(tournamentName);
  for (const [league, pattern] of HINTS) {
    if (pattern.test(text)) return resolveBasketballCompetition(league);
  }
  return null;
}

function competitionLeagues(value) {
  if (!value) return null;
  return new Set(String(value).split(',').map(item => item.trim()).filter(Boolean)
    .map(item => resolveBasketballCompetition(item).league));
}

function eventScheduledAt(event) {
  const value = event?.estimateStartTime ?? event?.startTime ?? event?.scheduledAt;
  if (typeof value === 'number' || /^\d+$/.test(String(value || ''))) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return new Date(parsed < 10 ** 12 ? parsed * 1000 : parsed).toISOString();
  }
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function providerTeamId(event, side) {
  const value = side === 'home' ? event?.homeTeamId ?? event?.homeTeam?.id : event?.awayTeamId ?? event?.awayTeam?.id;
  return String(value || `${side}:${providerTeamName(event, side)}`).trim();
}

function providerEventId(event) {
  return event?.eventId ?? event?.id ?? null;
}

function providerTeamName(event, side) {
  return event?.[`${side}TeamName`] || event?.[`${side}Team`]?.name || '';
}

function findExistingScheduledGame(db, {league, season, scheduledAt, homeName, awayName}) {
  const candidates = db.prepare(`SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      home.name AS homeName, away.name AS awayName
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ? AND g.status = 'scheduled'
      AND ABS(julianday(g.scheduled_at) - julianday(?)) <= 0.25`).all(league, season, scheduledAt);
  const options = schoolMatchOptions(league);
  const matching = candidates.filter(candidate => teamNamesMatch(candidate.homeName, homeName, options)
    && teamNamesMatch(candidate.awayName, awayName, options));
  return matching.length === 1 ? matching[0] : null;
}

function resolveFixtureTeams(db, {event, resolved, season, scheduledAt, homeName, awayName, now}) {
  const homeProviderId = providerTeamId(event, 'home');
  const awayProviderId = providerTeamId(event, 'away');
  const existingGame = findExistingScheduledGame(db, {league: resolved.league, season, scheduledAt, homeName, awayName});
  const homeAlias = getTeamAlias(db, 'sportybet', homeProviderId, season);
  const awayAlias = getTeamAlias(db, 'sportybet', awayProviderId, season);
  if (existingGame && (!homeAlias || homeAlias.canonicalTeamId === existingGame.homeTeamId)
    && (!awayAlias || awayAlias.canonicalTeamId === existingGame.awayTeamId)) {
    if (!homeAlias) putTeamAlias(db, {provider: 'sportybet', providerTeamId: homeProviderId, season, canonicalTeamId: existingGame.homeTeamId});
    if (!awayAlias) putTeamAlias(db, {provider: 'sportybet', providerTeamId: awayProviderId, season, canonicalTeamId: existingGame.awayTeamId});
    return {homeTeamId: existingGame.homeTeamId, awayTeamId: existingGame.awayTeamId};
  }
  const home = resolveBasketballClubAndTeam(db, {provider: 'sportybet', providerTeamId: homeProviderId, season, league: resolved.league, name: homeName, now});
  const away = resolveBasketballClubAndTeam(db, {provider: 'sportybet', providerTeamId: awayProviderId, season, league: resolved.league, name: awayName, now});
  return {homeTeamId: home.teamId, awayTeamId: away.teamId};
}

function syncSportyBetBasketballFixtures(db, {events = [], season = '2026/27', now = new Date().toISOString(), competition = null, dryRun = false} = {}) {
  season = normalizeSportyBetSeason(season);
  const allowedLeagues = competitionLeagues(competition);
  const filtered = (Array.isArray(events) ? events : []).map(event => ({event, competition: resolveSportyBetCompetition(event?.tournamentName)}))
    .filter(item => item.competition && (!allowedLeagues || allowedLeagues.has(item.competition.league)));
  if (dryRun) return {fixturesSeen: filtered.length, gamesCreated: 0, gamesChanged: 0, gameIds: [], skipped: events.length - filtered.length, dryRun: true};
  if (!filtered.length) return {fixturesSeen: 0, gamesCreated: 0, gamesChanged: 0, gameIds: [], skipped: events.length};

  const run = startImportRun(db, {season, requestedSource: 'sportybet', selectedSource: 'sportybet', now, summary: {sport: 'basketball', provider: 'sportybet', fixtures: filtered.length}});
  const gameIds = [];
  let gamesCreated = 0;
  let gamesChanged = 0;
  try {
    db.exec('BEGIN IMMEDIATE');
    for (const {event, competition: resolved} of filtered) {
      const scheduledAt = eventScheduledAt(event);
      const homeName = String(providerTeamName(event, 'home')).trim();
      const awayName = String(providerTeamName(event, 'away')).trim();
      const eventId = providerEventId(event);
      if (!scheduledAt || !homeName || !awayName || !eventId) continue;
      const teams = resolveFixtureTeams(db, {event, resolved, season, scheduledAt, homeName, awayName, now});
      const resolvedGame = resolveGame(db, {provider: 'sportybet', providerGameId: String(eventId), league: resolved.league, season, scheduledAt, homeTeamId: teams.homeTeamId, awayTeamId: teams.awayTeamId});
      const existing = db.prepare('SELECT id, status FROM games WHERE id = ?').get(resolvedGame.id);
      db.prepare(`INSERT INTO games
        (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
        VALUES (?, 'basketball', ?, ?, ?, 'scheduled', ?, ?, NULL, NULL, 'sportybet', ?)
        ON CONFLICT(id) DO UPDATE SET league = excluded.league, season = excluded.season,
          scheduled_at = excluded.scheduled_at, home_team_id = excluded.home_team_id,
          away_team_id = excluded.away_team_id, selected_source = games.selected_source,
          updated_at = excluded.updated_at
        WHERE games.status = 'scheduled'`).run(resolvedGame.id, resolved.league, season, scheduledAt, teams.homeTeamId, teams.awayTeamId, now);
      if (!existing) gamesCreated += 1;
      else if (existing.status === 'scheduled') gamesChanged += 1;
      putGameSource(db, {gameId: resolvedGame.id, provider: 'sportybet', providerGameId: String(eventId), status: 'scheduled', scheduledAt, fetchedAt: now, payload: event, importRunId: run.id});
      gameIds.push(resolvedGame.id);
    }
    db.exec('COMMIT');
    finishImportRun(db, run.id, {status: 'succeeded', finishedAt: now, counters: {fixturesSeen: filtered.length, finalGamesSeen: 0, canonicalGamesChanged: gamesCreated + gamesChanged, playerLinesChanged: 0}, summary: {sport: 'basketball', provider: 'sportybet'}});
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    finishImportRun(db, run.id, {status: 'failed', finishedAt: now, counters: {}, summary: {error: error.message}});
    throw error;
  }
  return {fixturesSeen: filtered.length, gamesCreated, gamesChanged, gameIds, skipped: events.length - filtered.length, runId: run.id};
}

module.exports = {competitionLeagues, eventScheduledAt, findExistingScheduledGame, normalizeSportyBetSeason, normalizeTournament, providerEventId, providerTeamId, resolveSportyBetCompetition, syncSportyBetBasketballFixtures};
