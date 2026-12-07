'use strict';

const {fetchWithTimeout} = require('./fetch-utils');
const {HistoryImportError} = require('../history');

const REQUIRED_COLUMNS = [
  'season', 'player_id', 'player_name', 'team_id', 'team_name', 'game_id', 'game_date',
  'min', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'reb', 'ast', 'stl', 'blk', 'tov', 'season_type',
];

function parseCsvRows(text) {
  if (typeof text !== 'string' || text.length === 0) throw new HistoryImportError('hoopR CSV is empty');
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        value += ch;
      }
    } else if (ch === '"' && value.length === 0) {
      quoted = true;
    } else if (ch === ',') {
      row.push(value);
      value = '';
    } else if (ch === '\n') {
      row.push(value);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      value = '';
    } else if (ch === '\r') {
      if (text[i + 1] !== '\n') {
        row.push(value);
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
        value = '';
      }
    } else {
      value += ch;
    }
  }
  if (quoted) throw new HistoryImportError('hoopR CSV has an unterminated quoted field');
  if (value !== '' || row.length > 0) {
    row.push(value);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return rows;
}

function parseHoopRMinutes(raw) {
  const value = String(raw ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.round(Number(value));
  const match = /^(\d+):(\d{1,2})$/.exec(value);
  return match ? Math.round(Number(match[1]) + Number(match[2]) / 60) : 0;
}

function numberOrNull(raw) {
  const value = String(raw ?? '').trim();
  if (value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value, label) {
  const result = String(value ?? '').trim();
  if (!result) throw new HistoryImportError(`${label} is required`);
  return result;
}

function seasonLabel(endingYear) {
  const value = text(endingYear, 'endingYear');
  if (!/^\d{4}$/.test(value)) throw new HistoryImportError('endingYear must be a four-digit year');
  const start = Number(value) - 1;
  return `${start}/${value.slice(-2)}`;
}

function hoopRSeasonUrl(endingYear) {
  const year = text(endingYear, 'endingYear');
  if (!/^\d{4}$/.test(year)) throw new HistoryImportError('endingYear must be a four-digit year');
  return `https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nba_stats_player_game_logs/player_game_logs_${year}.csv`;
}

function lineCounts(row, minutes) {
  return {
    gp: 1,
    min: minutes,
    fga: numberOrNull(row.fga),
    fgm: numberOrNull(row.fgm),
    tpa: numberOrNull(row.fg3a),
    tpm: numberOrNull(row.fg3m),
    fta: numberOrNull(row.fta),
    ftm: numberOrNull(row.ftm),
    reb: numberOrNull(row.reb),
    ast: numberOrNull(row.ast),
    stl: numberOrNull(row.stl),
    blk: numberOrNull(row.blk),
    tov: numberOrNull(row.tov),
  };
}

function parseHoopRCsv(csv, {endingYear, seasonType = 'all'} = {}) {
  const year = text(endingYear, 'endingYear');
  const season = seasonLabel(year);
  if (!['all', 'regular', 'playoffs'].includes(seasonType)) {
    throw new HistoryImportError('seasonType must be all, regular, or playoffs');
  }
  const rows = parseCsvRows(csv);
  if (rows.length < 2) throw new HistoryImportError('hoopR CSV has no data rows');
  const headers = rows[0].map(header => header.trim().toLowerCase());
  for (const column of REQUIRED_COLUMNS) {
    if (!headers.includes(column)) throw new HistoryImportError(`hoopR CSV missing required column "${column}"`);
  }
  const games = new Map();
  const teams = new Map();
  const seenLines = new Set();
  for (let index = 1; index < rows.length; index++) {
    const values = rows[index];
    if (values.length !== headers.length) throw new HistoryImportError(`hoopR CSV row ${index + 1} has the wrong number of columns`);
    const row = Object.fromEntries(headers.map((header, column) => [header, values[column]]));
    if (text(row.season, `row ${index + 1}.season`) !== year) {
      throw new HistoryImportError(`row ${index + 1} belongs to season ${row.season}, expected ${year}`);
    }
    const rowSeasonType = text(row.season_type, `row ${index + 1}.season_type`).toLowerCase();
    if (seasonType !== 'all' && rowSeasonType !== seasonType) continue;
    const minutes = parseHoopRMinutes(row.min);
    if (minutes <= 0) continue;
    const gameId = text(row.game_id, `row ${index + 1}.game_id`);
    const rawTeamId = text(row.team_id, `row ${index + 1}.team_id`);
    const rawPlayerId = text(row.player_id, `row ${index + 1}.player_id`);
    const teamId = `hoopr-team-${rawTeamId}`;
    const playerId = `hoopr-player-${rawPlayerId}`;
    if (!teams.has(teamId)) teams.set(teamId, {id: teamId, name: text(row.team_name, `row ${index + 1}.team_name`)});
    const lineKey = `${gameId}|${playerId}`;
    if (seenLines.has(lineKey)) throw new HistoryImportError(`duplicate player-game row for ${lineKey}`);
    seenLines.add(lineKey);
    if (!games.has(gameId)) games.set(gameId, {id: `hoopr-game-${gameId}`, date: text(row.game_date, `row ${index + 1}.game_date`), teamIds: [], lines: []});
    const game = games.get(gameId);
    if (!game.teamIds.includes(teamId)) game.teamIds.push(teamId);
    const points = numberOrNull(row.pts ?? row.points);
    game.lines.push({
      playerId,
      name: text(row.player_name, `row ${index + 1}.player_name`),
      teamId,
      pos: null,
      rating: null,
      ...(points === null ? {} : {points}),
      counts: lineCounts(row, minutes),
    });
  }

  const matches = [...games.values()].map(game => {
    if (game.teamIds.length !== 2) throw new HistoryImportError(`${game.id} must contain exactly two teams`);
    return {id: game.id, date: game.date, teams: game.teamIds, lines: game.lines};
  });
  if (matches.length === 0) throw new HistoryImportError('hoopR CSV has no positive-minute rows for the requested season type');
  return {
    sport: 'basketball',
    source: 'hoopR-nba-stats',
    competition: 'NBA',
    season,
    teams: [...teams.values()],
    matches,
    ages: {},
    finishedMatches: matches.length,
  };
}

async function fetchHoopRSeason({endingYear, seasonType = 'all', fetchImpl = globalThis.fetch} = {}) {
  const url = hoopRSeasonUrl(endingYear);
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, url, {headers: {accept: 'text/csv'}});
  } catch (error) {
    throw new HistoryImportError(`hoopR release download failed: ${error.message}`);
  }
  if (!response || !response.ok) throw new HistoryImportError(`hoopR release returned HTTP ${response?.status ?? 'unknown'}`);
  let csv;
  try {
    csv = await response.text();
  } catch (error) {
    throw new HistoryImportError(`hoopR release body could not be read: ${error.message}`);
  }
  return parseHoopRCsv(csv, {endingYear, seasonType});
}

module.exports = {parseHoopRCsv, parseHoopRMinutes, hoopRSeasonUrl, fetchHoopRSeason};
