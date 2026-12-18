'use strict';

const fs = require('node:fs');
const {HistoryImportError} = require('../../history');
const {parseFlashscoreLine} = require('../flashscore');
const {resolveBasketballCompetition} = require('../../basketball/competitions');

const ALLOWED_STATUSES = new Set(['scheduled', 'live', 'final', 'postponed', 'cancelled']);

function parseScoreValue(raw, label) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new HistoryImportError(`${label} must be a non-negative finite score`);
  }
  return parsed;
}

function assertFresh(capturedAt, requestedDate) {
  if (!requestedDate) return;
  const captured = Date.parse(capturedAt);
  const target = Date.parse(`${requestedDate}T00:00:00.000Z`);
  if (!Number.isFinite(captured) || !Number.isFinite(target) || Math.abs(captured - target) > 36 * 3600000) {
    throw new HistoryImportError('Flashscore capture is stale');
  }
}

function seasonMatches(captureSeason, requestedSeason) {
  if (!requestedSeason) return true;
  const rawCapture = String(captureSeason || '').trim();
  const rawRequested = String(requestedSeason).trim();
  if (rawCapture === rawRequested) return true;
  const startYear = rawRequested.slice(0, 4);
  if (!/^\d{4}$/.test(startYear)) return false;
  const splitLabel = `${startYear}/${String(Number(startYear) + 1).slice(-2)}`;
  return rawCapture === splitLabel || rawCapture === startYear;
}

function parseFlashscoreBasketballCapture(capture, {expectedLeague = null, requestedDate = null} = {}) {
  if (!capture || capture.sport !== 'basketball') {
    throw new HistoryImportError('Flashscore capture must be basketball data');
  }
  const competition = resolveBasketballCompetition(capture.league || expectedLeague || 'NBA');
  if (expectedLeague) {
    const expected = resolveBasketballCompetition(expectedLeague);
    if (competition.id !== expected.id) {
      throw new HistoryImportError(`Flashscore capture league "${capture.league}" does not match expected "${expected.league}"`);
    }
  }
  if (!capture.season || !capture.capturedAt || !Array.isArray(capture.teams) || !Array.isArray(capture.games)) {
    throw new HistoryImportError('Flashscore capture is incomplete');
  }
  assertFresh(capture.capturedAt, requestedDate);

  const teams = capture.teams.map(team => ({
    providerTeamId: String(team.providerTeamId),
    name: String(team.name),
    code: team.code ? String(team.code).trim().toUpperCase() : null,
    sourceUrl: team.sourceUrl || null,
  }));
  const teamObjects = teams.map(team => ({id: team.providerTeamId, name: team.name}));
  const teamCodes = Object.fromEntries(teams.map(team => [team.providerTeamId, team.providerTeamId]));
  for (const team of teams) {
    if (team.code) teamCodes[team.code] = team.providerTeamId;
  }

  const games = capture.games.map((game, index) => {
    if (!game.providerGameId || !game.scheduledAt || !game.homeProviderTeamId || !game.awayProviderTeamId) {
      throw new HistoryImportError(`Flashscore game ${index} is incomplete`);
    }
    if (!ALLOWED_STATUSES.has(game.status)) {
      throw new HistoryImportError(`Flashscore game ${game.providerGameId} has invalid status`);
    }
    const rows = Array.isArray(game.playerRows) ? game.playerRows : [];
    if (game.status === 'final' && rows.length === 0) {
      throw new HistoryImportError(`Flashscore game ${game.providerGameId} has no player rows`);
    }
    const playerLines = rows.map(row => {
      const line = parseFlashscoreLine(row, teamObjects, teamCodes);
      return {
        providerPlayerId: line.playerId,
        providerName: line.name,
        providerTeamId: line.teamId,
        birthDate: null,
        started: row.started === true ? true : row.started === false ? false : null,
        rawPosition: row.position || null,
        positionEvidence: null,
        minutes: line.counts.min,
        points: line.points,
        counts: line.counts,
        rating: line.rating,
        sourceUrl: row.sourceUrl || null,
      };
    });
    const homeScore = parseScoreValue(game.homeScore, `Flashscore game ${game.providerGameId} homeScore`);
    const awayScore = parseScoreValue(game.awayScore, `Flashscore game ${game.providerGameId} awayScore`);
    if (game.status === 'final') {
      if (homeScore === null || awayScore === null) {
        throw new HistoryImportError(`Flashscore game ${game.providerGameId} final scores are incomplete`);
      }
      if (new Set(playerLines.map(line => line.providerTeamId)).size < 2) {
        throw new HistoryImportError(`Flashscore game ${game.providerGameId} has an incomplete player table`);
      }
      const homeSum = playerLines
        .filter(line => line.providerTeamId === String(game.homeProviderTeamId))
        .reduce((sum, line) => sum + (line.points ?? 0), 0);
      const awaySum = playerLines
        .filter(line => line.providerTeamId === String(game.awayProviderTeamId))
        .reduce((sum, line) => sum + (line.points ?? 0), 0);
      if (homeSum !== homeScore || awaySum !== awayScore) {
        throw new HistoryImportError(`Flashscore game ${game.providerGameId} player points do not reconcile to team score`);
      }
    }
    return {
      providerGameId: String(game.providerGameId),
      scheduledAt: String(game.scheduledAt),
      status: game.status,
      homeProviderTeamId: String(game.homeProviderTeamId),
      awayProviderTeamId: String(game.awayProviderTeamId),
      homeScore,
      awayScore,
      periodScores: game.periodScores || null,
      sourceUrl: game.sourceUrl || null,
      payload: game,
      playerLines,
    };
  });

  return {
    sport: 'basketball',
    league: competition.league,
    competitionId: competition.id,
    season: String(capture.season),
    provider: 'flashscore-web',
    fetchedAt: capture.capturedAt,
    requestedDate,
    teams,
    games,
  };
}

function readFlashscoreBasketballCapture({captureFile, expectedLeague = null, season = null, requestedDate = null} = {}) {
  if (!captureFile) throw new HistoryImportError('Flashscore fallback requires a fresh manual capture');
  const capture = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
  if (!seasonMatches(capture.season, season)) {
    throw new HistoryImportError('Flashscore capture season does not match requested season');
  }
  return parseFlashscoreBasketballCapture(capture, {expectedLeague, requestedDate});
}

module.exports = {
  parseFlashscoreBasketballCapture,
  readFlashscoreBasketballCapture,
};
