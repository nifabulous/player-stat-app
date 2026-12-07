'use strict';
const {SPORTS, keysFor, BASKETBALL_OPTIONAL_KEYS} = require('./keys');
const {buildLiveDataset} = require('./aggregate');
const {replaceHistoricalDataset} = require('./db');

class HistoryImportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HistoryImportError';
  }
}

const MATCH_STATUSES = new Set(['scheduled', 'live', 'finished', 'postponed', 'cancelled']);

function text(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw new HistoryImportError(`${label} is required`);
  return value.trim();
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HistoryImportError(`${label} must be an object`);
  }
  return value;
}

function optionalNonNegativeNumber(value, label) {
  if (value !== undefined && value !== null &&
      (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    throw new HistoryImportError(`${label} must be a non-negative finite number or null`);
  }
  return value ?? null;
}

function validateCounts(value, sport, label) {
  object(value, `${label}.counts`);
  const keys = keysFor(sport);
  const allowed = new Set(sport === 'basketball' ? [...keys, ...BASKETBALL_OPTIONAL_KEYS] : keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new HistoryImportError(`${label} has unknown count key "${key}"`);
    const count = value[key];
    if (count !== null && (typeof count !== 'number' || !Number.isFinite(count))) {
      throw new HistoryImportError(`${label}.counts.${key} must be a finite number or null`);
    }
  }
  return {...value};
}

function validateHistoricalInput(input) {
  object(input, 'historical input');
  const sport = text(input.sport, 'sport');
  if (!SPORTS.includes(sport)) throw new HistoryImportError('sport must be football or basketball');
  const source = text(input.source, 'source');
  const competition = text(input.competition, 'competition');
  const season = text(input.season, 'season');

  if (!Array.isArray(input.teams) || input.teams.length < 2) {
    throw new HistoryImportError('teams must contain at least two entries');
  }
  const teamIds = new Set();
  const teams = input.teams.map((team, index) => {
    object(team, `teams[${index}]`);
    const id = text(team.id, `teams[${index}].id`);
    const name = text(team.name, `teams[${index}].name`);
    if (teamIds.has(id)) throw new HistoryImportError(`teams contains duplicate id "${id}"`);
    teamIds.add(id);
    return {id, name};
  });

  if (!Array.isArray(input.matches)) throw new HistoryImportError('matches must be an array');
  const matchIds = new Set();
  const playerIds = new Set();
  const matches = input.matches.map((match, matchIndex) => {
    object(match, `matches[${matchIndex}]`);
    const id = text(match.id, `matches[${matchIndex}].id`);
    const date = text(match.date, `matches[${matchIndex}].date`);
    if (matchIds.has(id)) throw new HistoryImportError(`matches contains duplicate id "${id}"`);
    matchIds.add(id);
    if (!Array.isArray(match.teams) || match.teams.length !== 2 || new Set(match.teams).size !== 2) {
      throw new HistoryImportError(`matches[${matchIndex}].teams must contain two different team ids`);
    }
    for (const teamId of match.teams) {
      if (!teamIds.has(teamId)) throw new HistoryImportError(`matches[${matchIndex}] references unknown team "${teamId}"`);
    }
    if (!Array.isArray(match.lines)) throw new HistoryImportError(`matches[${matchIndex}].lines must be an array`);
    let status;
    if (match.status !== undefined && match.status !== null && match.status !== '') {
      status = text(match.status, `matches[${matchIndex}].status`);
      if (!MATCH_STATUSES.has(status)) throw new HistoryImportError(`matches[${matchIndex}].status is invalid`);
    }
    const lines = match.lines.map((line, lineIndex) => {
      object(line, `matches[${matchIndex}].lines[${lineIndex}]`);
      const label = `matches[${matchIndex}].lines[${lineIndex}]`;
      const playerId = text(line.playerId, `${label}.playerId`);
      const name = text(line.name, `${label}.name`);
      const teamId = text(line.teamId, `${label}.teamId`);
      const pos = line.pos === null || line.pos === undefined || line.pos === '' ? null : text(line.pos, `${label}.pos`);
      if (!match.teams.includes(teamId)) throw new HistoryImportError(`${label} references a team not in the match`);
      if (line.rating !== null && line.rating !== undefined &&
          (typeof line.rating !== 'number' || !Number.isFinite(line.rating))) {
        throw new HistoryImportError(`${label}.rating must be a finite number or null`);
      }
      playerIds.add(playerId);
      return {
        playerId,
        name,
        teamId,
        pos,
        rating: line.rating ?? null,
        points: optionalNonNegativeNumber(line.points, `${label}.points`),
        counts: validateCounts(line.counts, sport, label),
      };
    });
    let score;
    if (match.score !== undefined) {
      object(match.score, `matches[${matchIndex}].score`);
      const home = optionalNonNegativeNumber(match.score.home, `matches[${matchIndex}].score.home`);
      const away = optionalNonNegativeNumber(match.score.away, `matches[${matchIndex}].score.away`);
      if (home === null || away === null) throw new HistoryImportError(`matches[${matchIndex}].score must include home and away`);
      score = {home, away};
    }
    const sourceUrl = match.sourceUrl === undefined ? undefined : text(match.sourceUrl, `matches[${matchIndex}].sourceUrl`);
    return {
      id, date, teams: [...match.teams], lines,
      ...(status ? {status} : {}),
      ...(score ? {score} : {}),
      ...(sourceUrl ? {sourceUrl} : {}),
    };
  });

  const agesInput = input.ages === undefined ? {} : object(input.ages, 'ages');
  const ages = {};
  for (const [playerId, age] of Object.entries(agesInput)) {
    if (age !== null && (typeof age !== 'number' || !Number.isFinite(age))) {
      throw new HistoryImportError(`ages.${playerId} must be a finite number or null`);
    }
    ages[playerId] = age;
  }
  if (input.finishedMatches !== undefined &&
      (!Number.isInteger(input.finishedMatches) || input.finishedMatches < 0)) {
    throw new HistoryImportError('finishedMatches must be a non-negative integer');
  }

  return {
    sport,
    source,
    competition,
    season,
    teams,
    matches,
    ages,
    finishedMatches: input.finishedMatches,
  };
}

function importHistoricalDataset(db, input, {now = () => new Date().toISOString()} = {}) {
  const normalized = validateHistoricalInput(input);
  const importedAt = typeof now === 'function' ? now() : now;
  text(importedAt, 'importedAt');
  const dataset = buildLiveDataset({
    ...normalized,
    finishedMatches: normalized.finishedMatches ?? normalized.matches.length,
    syncedAt: importedAt,
  });
  const history = {
    source: normalized.source,
    competition: normalized.competition,
    season: normalized.season,
    players: dataset.players.length,
    matches: dataset.coverage.matches,
  };
  const stored = replaceHistoricalDataset(db, {
    sport: normalized.sport,
    source: normalized.source,
    competition: normalized.competition,
    season: normalized.season,
    importedAt,
    data: {history, dataset, matches: normalized.matches},
  });
  return {...stored, players: history.players, matches: history.matches, coverage: dataset.coverage};
}

async function importHoopRSeason(db, {endingYear, seasonType = 'all', fetchImpl, now} = {}) {
  const {fetchHoopRSeason} = require('./providers/hoopr');
  const input = await fetchHoopRSeason({endingYear, seasonType, fetchImpl});
  return importHistoricalDataset(db, input, {now});
}

async function importStatsBombDataset(db, {competitionId, seasonId, fetchImpl, now} = {}) {
  const {fetchStatsBombDataset} = require('./providers/statsbomb');
  const input = await fetchStatsBombDataset({competitionId, seasonId, fetchImpl});
  return importHistoricalDataset(db, input, {now});
}

async function importFbrefDataset(db, options = {}) {
  const {fetchFbrefDataset} = require('./providers/fbref');
  const input = await fetchFbrefDataset(options);
  return importHistoricalDataset(db, input, {now: options.now});
}

module.exports = {
  HistoryImportError,
  validateHistoricalInput,
  importHistoricalDataset,
  importHoopRSeason,
  importStatsBombDataset,
  importFbrefDataset,
};
