'use strict';

const {normGameStats, normTeams} = require('./api-nba');
const {payloadHash} = require('../canonical-store');

function seasonLabel(season) {
  const value = String(season);
  return /^\d{4}$/.test(value) ? `${value}/${String((Number(value) + 1) % 100).padStart(2, '0')}` : value;
}

function apiStatus(game) {
  const value = game.status?.short ?? game.status?.long;
  if (value === 1 || /not started|scheduled|pending/i.test(String(value))) return 'scheduled';
  if (value === 2 || /live|progress/i.test(String(value))) return 'live';
  if (value === 3 || /finished|final|ended/i.test(String(value))) return 'final';
  if (value === 4 || /postponed|delayed/i.test(String(value))) return 'postponed';
  if (value === 5 || /cancelled|canceled|abandoned/i.test(String(value))) return 'cancelled';
  throw new Error(`unsupported API-NBA game status: ${String(value)}`);
}

function score(game, side) {
  const value = game.scores?.[side]?.total;
  return value === null || value === undefined ? null : Number.isFinite(Number(value)) ? Number(value) : null;
}

async function probeApiNba({client, league = 'standard'} = {}) {
  const result = await client.get('/teams', {league}, {ttlHours: 0});
  const teams = normTeams(result.response);
  if (!Array.isArray(result.response) || teams.length === 0) throw new Error('API-NBA capability check returned no franchise teams');
  return {ok: true, teams: teams.length};
}

async function fetchApiNbaBatch({client, league = 'standard', season, requestedDate = null, correctionDays = 7, positionsOnly = false, existingGameSources = new Map(), now = new Date().toISOString()} = {}) {
  const teamResponse = await client.get('/teams', {league}, {ttlHours: 24});
  const teams = normTeams(teamResponse.response).map(team => ({providerTeamId: team.apiId, name: team.name, sourceUrl: null}));
  const fixtureResponse = await client.get('/games', {league, season}, {ttlHours: 6});
  const rawGames = Array.isArray(fixtureResponse.response) ? fixtureResponse.response : [];
  const minDate = requestedDate ? new Date(`${requestedDate}T00:00:00.000Z`).getTime() - correctionDays * 86400000 : null;
  const maxDate = requestedDate ? new Date(`${requestedDate}T23:59:59.999Z`).getTime() : null;
  const games = [];
  for (const raw of rawGames) {
    const scheduledAt = raw.date?.start;
    const time = Date.parse(scheduledAt);
    if (!Number.isFinite(time)) throw new Error(`API-NBA game ${raw.id} has no valid start time`);
    if (minDate !== null && (time < minDate || time > maxDate)) continue;
    const status = apiStatus(raw);
    const providerGameId = String(raw.id);
    const existing = existingGameSources.get(providerGameId);
    const playerLines = status === 'final' && (positionsOnly || !existing || existing.status !== 'final' || existing.payloadHash !== payloadHash(raw))
      ? normGameStats((await client.get('/players/statistics', {game: raw.id}, {ttlHours: 1})).response)
      : [];
    games.push({
      providerGameId,
      scheduledAt,
      status,
      homeProviderTeamId: String(raw.teams.home.id),
      awayProviderTeamId: String(raw.teams.visitors.id),
      homeScore: score(raw, 'home'),
      awayScore: score(raw, 'visitors'),
      sourceUrl: null,
      payload: raw,
      playerLines: playerLines.map(line => ({
        providerPlayerId: String(line.playerId.replace(/^bb-/, '')),
        providerName: line.name,
        providerTeamId: String(line.teamId.replace(/^bbt-/, '')),
        birthDate: null,
        started: null,
        rawPosition: line.pos,
        positionEvidence: null,
        minutes: line.counts.min,
        points: line.points,
        counts: line.counts,
        rating: line.rating,
        sourceUrl: null,
      })),
    });
  }
  return {sport: 'basketball', league: 'NBA', season: seasonLabel(season), provider: 'api-nba', fetchedAt: now, requestedDate, teams, games};
}

module.exports = {probeApiNba, fetchApiNbaBatch, seasonLabel};
