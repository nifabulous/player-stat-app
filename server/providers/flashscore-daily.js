'use strict';

const fs = require('node:fs');
const {HistoryImportError} = require('../history');
const {parseFlashscoreLine} = require('./flashscore');

function assertFresh(capturedAt, requestedDate) {
  if (!requestedDate) return;
  const captured = Date.parse(capturedAt);
  const target = Date.parse(`${requestedDate}T00:00:00.000Z`);
  if (!Number.isFinite(captured) || !Number.isFinite(target) || Math.abs(captured - target) > 36 * 3600000) throw new HistoryImportError('Flashscore capture is stale');
}

function parseFlashscoreCapture(capture, {requestedDate = null} = {}) {
  if (!capture || capture.sport !== 'basketball' || capture.league !== 'NBA') throw new HistoryImportError('Flashscore capture must be NBA basketball data');
  if (!capture.season || !capture.capturedAt || !Array.isArray(capture.teams) || !Array.isArray(capture.games)) throw new HistoryImportError('Flashscore capture is incomplete');
  assertFresh(capture.capturedAt, requestedDate);
  const teams = capture.teams.map(team => ({providerTeamId: String(team.providerTeamId), name: String(team.name), sourceUrl: team.sourceUrl || null}));
  const teamObjects = teams.map(team => ({id: team.providerTeamId, name: team.name}));
  const games = capture.games.map((game, index) => {
    if (!game.providerGameId || !game.scheduledAt || !game.homeProviderTeamId || !game.awayProviderTeamId) throw new HistoryImportError(`Flashscore game ${index} is incomplete`);
    if (!['scheduled', 'live', 'final', 'postponed', 'cancelled'].includes(game.status)) throw new HistoryImportError(`Flashscore game ${game.providerGameId} has invalid status`);
    const rows = Array.isArray(game.playerRows) ? game.playerRows : [];
    if (game.status === 'final' && rows.length === 0) throw new HistoryImportError(`Flashscore game ${game.providerGameId} has no player rows`);
    const teamCodes = Object.fromEntries(teamObjects.map(team => [team.id, team.id]));
    const playerLines = rows.map(row => {
      const line = parseFlashscoreLine(row, teamObjects, teamCodes);
      return {
        providerPlayerId: line.playerId,
        providerName: line.name,
        providerTeamId: line.teamId,
        birthDate: null,
        started: null,
        rawPosition: null,
        positionEvidence: null,
        minutes: line.counts.min,
        points: line.points,
        counts: line.counts,
        rating: line.rating,
        sourceUrl: row.sourceUrl || null,
      };
    });
    if (game.status === 'final' && new Set(playerLines.map(line => line.providerTeamId)).size < 2) throw new HistoryImportError(`Flashscore game ${game.providerGameId} has an incomplete player table`);
    return {
      providerGameId: String(game.providerGameId), scheduledAt: String(game.scheduledAt), status: game.status,
      homeProviderTeamId: String(game.homeProviderTeamId), awayProviderTeamId: String(game.awayProviderTeamId),
      homeScore: game.homeScore == null ? null : Number(game.homeScore), awayScore: game.awayScore == null ? null : Number(game.awayScore),
      sourceUrl: game.sourceUrl || null, payload: game, playerLines,
    };
  });
  return {sport: 'basketball', league: 'NBA', season: String(capture.season), provider: 'flashscore-web', fetchedAt: capture.capturedAt, requestedDate, teams, games};
}

function readFlashscoreCapture({captureFile, season, requestedDate = null} = {}) {
  if (!captureFile) throw new HistoryImportError('Flashscore fallback requires a fresh manual capture');
  const capture = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
  if (season && String(capture.season) !== String(season) && String(capture.season) !== `${String(season).slice(0, 4)}/${String(Number(String(season).slice(0, 4)) + 1).slice(-2)}`) throw new HistoryImportError('Flashscore capture season does not match requested season');
  return parseFlashscoreCapture(capture, {requestedDate});
}

module.exports = {parseFlashscoreCapture, readFlashscoreCapture};
