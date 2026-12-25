'use strict';

const {resolveBasketballCompetition} = require('./competitions');
const {resolveBasketballClubAndTeam} = require('./identity');
const {resolveGame} = require('../identity');
const {getTeamAlias, putTeamAlias, putGameSource, startImportRun, finishImportRun} = require('../canonical-store');
const {normalizeTeamName, schoolMatchOptions, teamNamesMatch} = require('./team-matching');
const {reviewedTeamName} = require('./reviewed-team-names');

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
  // "LNB Elite 2" is the second division and is not a configured competition.
  ['French LNB Élite', /\b(?:lnb|betclic)\s*elite\b(?!\s*2\b)/],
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

const SAME_TIP_DAYS = 15 / (24 * 60);

function scheduledGames(db, {league, season, scheduledAt, withinDays}) {
  return db.prepare(`SELECT g.id AS gameId, g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId,
      g.selected_source AS selectedSource, home.name AS homeName, away.name AS awayName
    FROM games g JOIN canonical_teams home ON home.id = g.home_team_id JOIN canonical_teams away ON away.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = ? AND g.season = ? AND g.status = 'scheduled'
      AND ABS(julianday(g.scheduled_at) - julianday(?)) <= ?`).all(league, season, scheduledAt, withinDays);
}

function findExistingScheduledGame(db, {league, season, scheduledAt, homeName, awayName}) {
  const home = reviewedTeamName(league, homeName);
  const away = reviewedTeamName(league, awayName);
  const options = schoolMatchOptions(league);
  const matching = scheduledGames(db, {league, season, scheduledAt, withinDays: 0.25})
    .filter(candidate => teamNamesMatch(candidate.homeName, home, options) && teamNamesMatch(candidate.awayName, away, options));
  // A game the results source lists beats a SportyBet-only row, which may be an old duplicate.
  const listed = matching.filter(candidate => candidate.selectedSource !== 'sportybet');
  const pool = listed.length ? listed : matching;
  return pool.length === 1 ? pool[0] : null;
}

// True when a source other than SportyBet has games for this club.
function hasResultsGames(db, teamId) {
  return Boolean(db.prepare(`SELECT 1 FROM games WHERE home_team_id = ? AND selected_source <> 'sportybet'
    UNION ALL SELECT 1 FROM games WHERE away_team_id = ? AND selected_source <> 'sportybet' LIMIT 1`).get(teamId, teamId));
}

function isOtherClub(db, {league, name, alias}, teamId) {
  const named = db.prepare("SELECT id FROM canonical_teams WHERE sport = 'basketball' AND league = ? AND lower(name) = lower(?)")
    .all(league, name).map(row => row.id);
  return [...named, alias?.canonicalTeamId].some(id => id && id !== teamId && hasResultsGames(db, id));
}

// A club plays once per tip time, so one side that matches by name identifies a fixture that the
// results source already lists, even when the other side uses a name nobody has reviewed yet.
function findGameByOneSide(db, {league, season, scheduledAt, home, away}) {
  // School names must match in full (see team-matching.js), so one side is not enough there.
  if (schoolMatchOptions(league).league) return null;
  const same = (left, right) => normalizeTeamName(left) === normalizeTeamName(right);
  const matching = scheduledGames(db, {league, season, scheduledAt, withinDays: SAME_TIP_DAYS}).filter(game => {
    if (game.selectedSource === 'sportybet') return false;
    const homeSame = same(game.homeName, home.name);
    const awaySame = same(game.awayName, away.name);
    if (homeSame && awaySame) return true;
    if (homeSame) return !isOtherClub(db, {league, ...away}, game.awayTeamId);
    return awaySame && !isOtherClub(db, {league, ...home}, game.homeTeamId);
  });
  return matching.length === 1 ? matching[0] : null;
}

function rebindSportyBetAlias(db, {providerTeamId: id, season, canonicalTeamId}) {
  db.prepare("UPDATE team_aliases SET canonical_team_id = ? WHERE provider = 'sportybet' AND provider_team_id = ? AND season = ?")
    .run(canonicalTeamId, id, season);
}

// Binds both SportyBet team ids to the clubs of an existing game. Returns null, and writes nothing,
// when either id already belongs to a different club that another source knows.
function bindFixtureToGame(db, {season, game, sides}) {
  const pairs = [[sides.home, game.homeTeamId], [sides.away, game.awayTeamId]];
  if (pairs.some(([side, teamId]) => side.alias && side.alias.canonicalTeamId !== teamId
    && !side.reviewed && hasResultsGames(db, side.alias.canonicalTeamId))) return null;
  for (const [side, teamId] of pairs) {
    if (!side.alias) putTeamAlias(db, {provider: 'sportybet', providerTeamId: side.providerTeamId, season, canonicalTeamId: teamId});
    else if (side.alias.canonicalTeamId !== teamId) rebindSportyBetAlias(db, {providerTeamId: side.providerTeamId, season, canonicalTeamId: teamId});
  }
  return {homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId};
}

function resolveFixtureTeams(db, {event, resolved, season, scheduledAt, homeName, awayName, now}) {
  const league = resolved.league;
  // A match id names one fixture. Once it is bound, keep that game's clubs.
  const bound = db.prepare(`SELECT g.home_team_id AS homeTeamId, g.away_team_id AS awayTeamId
    FROM game_sources gs JOIN games g ON g.id = gs.game_id WHERE gs.provider = 'sportybet' AND gs.provider_game_id = ?`)
    .get(String(providerEventId(event)));
  if (bound) return bound;

  const inLeague = teamId => Boolean(db.prepare('SELECT 1 FROM canonical_teams WHERE id = ? AND league = ?').get(teamId, league));
  const side = (key, rawName) => {
    let id = providerTeamId(event, key);
    let alias = getTeamAlias(db, 'sportybet', id, season);
    // SportyBet keeps one team id across competitions, but each competition has its own team row.
    if (alias && !inLeague(alias.canonicalTeamId)) {
      id = `${resolved.id}:${id}`;
      alias = getTeamAlias(db, 'sportybet', id, season);
    }
    const name = reviewedTeamName(league, rawName);
    return {providerTeamId: id, name, reviewed: name !== rawName, alias};
  };
  const sides = {home: side('home', homeName), away: side('away', awayName)};
  const byNames = findExistingScheduledGame(db, {league, season, scheduledAt, homeName, awayName});
  const game = (byNames && byNames.selectedSource !== 'sportybet' ? byNames
    : findGameByOneSide(db, {league, season, scheduledAt, ...sides})) || byNames;
  const attached = game && bindFixtureToGame(db, {season, game, sides});
  if (attached) return attached;

  const teamId = ({providerTeamId: id, name, reviewed, alias}) => {
    if (reviewed && alias) {
      const target = db.prepare("SELECT id FROM canonical_teams WHERE sport = 'basketball' AND league = ? AND lower(name) = lower(?)").get(league, name);
      if (target && target.id !== alias.canonicalTeamId) rebindSportyBetAlias(db, {providerTeamId: id, season, canonicalTeamId: target.id});
    }
    return resolveBasketballClubAndTeam(db, {provider: 'sportybet', providerTeamId: id, season, league, name, now}).teamId;
  };
  return {homeTeamId: teamId(sides.home), awayTeamId: teamId(sides.away)};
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
