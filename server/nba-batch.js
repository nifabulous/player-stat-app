'use strict';

const GAME_STATUSES = new Set(['scheduled', 'live', 'final', 'postponed', 'cancelled']);
const {BASKETBALL_KEYS, BASKETBALL_OPTIONAL_KEYS} = require('./keys');
const BASKETBALL_COUNT_KEYS = [...BASKETBALL_KEYS, ...BASKETBALL_OPTIONAL_KEYS];
const OPTIONAL_BASKETBALL_COUNT_KEYS = new Set(['pf', 'q1pts']);
const API_STATUS = new Map([
  [1, 'scheduled'],
  [2, 'live'],
  [3, 'final'],
  [4, 'postponed'],
  [5, 'cancelled'],
]);
const LINE_AVAILABILITY_STATUSES = new Set(['played', 'did-not-play', 'unknown']);

function fail(message) {
  throw new Error(message);
}

function nonEmpty(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} is required`);
  return value.trim();
}

function nullableFinite(value, label, {nonNegative = true} = {}) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || (nonNegative && value < 0)) {
    fail(`${label} must be a non-negative finite number or null`);
  }
  return value;
}

function normalizeGameStatus(value) {
  if (typeof value === 'number' && API_STATUS.has(value)) return API_STATUS.get(value);
  const raw = String(value ?? '').trim().toLowerCase();
  const aliases = {
    scheduled: 'scheduled', pending: 'scheduled', not_started: 'scheduled',
    live: 'live', in_play: 'live', ongoing: 'live',
    final: 'final', finished: 'final', ended: 'final',
    postponed: 'postponed', delayed: 'postponed',
    cancelled: 'cancelled', canceled: 'cancelled', abandoned: 'cancelled',
  };
  if (aliases[raw]) return aliases[raw];
  throw new Error(`unsupported game status: ${String(value)}`);
}

function normalizeCounts(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${label}.counts must be an object`);
  const counts = {};
  for (const key of BASKETBALL_COUNT_KEYS) {
    if (OPTIONAL_BASKETBALL_COUNT_KEYS.has(key) && !Object.prototype.hasOwnProperty.call(raw, key)) continue;
    counts[key] = nullableFinite(raw[key] === undefined ? null : raw[key], `${label}.counts.${key}`);
  }
  for (const key of Object.keys(raw)) {
    if (!BASKETBALL_COUNT_KEYS.includes(key)) fail(`${label}.counts has unknown key "${key}"`);
  }
  return counts;
}

function normalizeLine(raw, game, index) {
  const label = `games[${index}].playerLines`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${label} must contain objects`);
  const providerPlayerId = nonEmpty(raw.providerPlayerId, `${label}.providerPlayerId`);
  const providerTeamId = nonEmpty(raw.providerTeamId, `${label}.providerTeamId`);
  if (![game.homeProviderTeamId, game.awayProviderTeamId].includes(providerTeamId)) {
    fail(`${label} references a team outside the game`);
  }
  const minutes = nullableFinite(raw.minutes, `${label}.minutes`);
  const points = nullableFinite(raw.points, `${label}.points`);
  const started = raw.started === null || raw.started === undefined ? null : Boolean(raw.started);
  const played = raw.played === null || raw.played === undefined ? true : Boolean(raw.played);
  const availabilityStatus = raw.availabilityStatus === null || raw.availabilityStatus === undefined
    ? (played ? 'played' : 'did-not-play')
    : nonEmpty(raw.availabilityStatus, `${label}.availabilityStatus`).toLowerCase();
  if (!LINE_AVAILABILITY_STATUSES.has(availabilityStatus)) fail(`${label}.availabilityStatus is invalid`);
  if (!played && availabilityStatus !== 'did-not-play') fail(`${label}.availabilityStatus must be did-not-play when played is false`);
  const notPlayedReason = raw.notPlayedReason === null || raw.notPlayedReason === undefined || raw.notPlayedReason === ''
    ? null : nonEmpty(raw.notPlayedReason, `${label}.notPlayedReason`);
  const rawPosition = raw.rawPosition === null || raw.rawPosition === undefined || raw.rawPosition === '' ? null : nonEmpty(raw.rawPosition, `${label}.rawPosition`);
  return {
    providerPlayerId,
    providerName: nonEmpty(raw.providerName, `${label}.providerName`),
    providerTeamId,
    birthDate: raw.birthDate ?? null,
    started,
    rawPosition,
    positionEvidence: raw.positionEvidence ?? null,
    minutes,
    points,
    played,
    availabilityStatus,
    notPlayedReason,
    counts: normalizeCounts(raw.counts, `${label}[${index}]`),
    rating: nullableFinite(raw.rating, `${label}.rating`, {nonNegative: false}),
    sourceUrl: raw.sourceUrl == null ? null : nonEmpty(raw.sourceUrl, `${label}.sourceUrl`),
  };
}

function normalizePositionRow(raw, index, teamIds, fetchedAt) {
  const label = `positionRows[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${label} must contain an object`);
  const providerPlayerId = nonEmpty(raw.providerPlayerId, `${label}.providerPlayerId`);
  const providerName = nonEmpty(raw.providerName, `${label}.providerName`);
  const providerTeamId = nonEmpty(raw.providerTeamId, `${label}.providerTeamId`);
  if (!teamIds.has(providerTeamId)) fail(`${label} references an unknown team`);
  const rawPosition = nonEmpty(raw.rawPosition, `${label}.rawPosition`);
  const evidence = raw.positionEvidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) fail(`${label}.positionEvidence is required`);
  const source = nonEmpty(evidence.source, `${label}.positionEvidence.source`).toLowerCase();
  if (!['official', 'reviewed', 'flashscore'].includes(source)) fail(`${label}.positionEvidence.source is invalid`);
  const evidencePosition = nonEmpty(evidence.rawPosition || rawPosition, `${label}.positionEvidence.rawPosition`);
  const sourceUrl = raw.sourceUrl ?? evidence.sourceUrl ?? null;
  if (sourceUrl !== null) nonEmpty(sourceUrl, `${label}.sourceUrl`);
  const retrievedAt = evidence.retrievedAt || fetchedAt;
  if (!Number.isFinite(Date.parse(retrievedAt))) fail(`${label}.positionEvidence.retrievedAt must be an ISO timestamp`);
  return {
    providerPlayerId,
    providerName,
    providerTeamId,
    rawPosition,
    sourceUrl,
    positionEvidence: {source, rawPosition: evidencePosition, sourceUrl, retrievedAt},
  };
}

function assertNormalizedNbaBatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('NBA batch must be an object');
  if (input.sport !== 'basketball') fail('NBA batch sport must be basketball');
  const batch = {
    sport: input.sport,
    league: nonEmpty(input.league, 'league'),
    season: nonEmpty(input.season, 'season'),
    provider: nonEmpty(input.provider, 'provider'),
    fetchedAt: nonEmpty(input.fetchedAt, 'fetchedAt'),
    requestedDate: input.requestedDate == null ? null : nonEmpty(input.requestedDate, 'requestedDate'),
    teams: [],
    positionRows: [],
    games: [],
  };
  if (!Number.isFinite(Date.parse(batch.fetchedAt))) fail('fetchedAt must be an ISO timestamp');
  if (!Array.isArray(input.teams) || input.teams.length < 2) fail('teams must contain at least two entries');
  const teams = new Set();
  for (const [index, team] of input.teams.entries()) {
    const id = nonEmpty(team?.providerTeamId, `teams[${index}].providerTeamId`);
    if (teams.has(id)) fail(`duplicate provider team ID: ${id}`);
    teams.add(id);
    batch.teams.push({
      providerTeamId: id,
      name: nonEmpty(team.name, `teams[${index}].name`),
      sourceUrl: team.sourceUrl == null ? null : nonEmpty(team.sourceUrl, `teams[${index}].sourceUrl`),
    });
  }
  if (input.positionRows !== undefined && !Array.isArray(input.positionRows)) fail('positionRows must be an array');
  const positionIds = new Set();
  for (const [index, rawPosition] of (input.positionRows || []).entries()) {
    const position = normalizePositionRow(rawPosition, index, teams, batch.fetchedAt);
    const key = `${position.providerTeamId}|${position.providerPlayerId}`;
    if (positionIds.has(key)) fail(`duplicate position row: ${key}`);
    positionIds.add(key);
    batch.positionRows.push(position);
  }
  if (!Array.isArray(input.games)) fail('games must be an array');
  const gameIds = new Set();
  const lineIds = new Set();
  for (const [index, rawGame] of input.games.entries()) {
    const label = `games[${index}]`;
    const providerGameId = nonEmpty(rawGame?.providerGameId, `${label}.providerGameId`);
    if (gameIds.has(providerGameId)) fail(`duplicate provider game ID: ${providerGameId}`);
    gameIds.add(providerGameId);
    const scheduledAt = nonEmpty(rawGame.scheduledAt, `${label}.scheduledAt`);
    if (!Number.isFinite(Date.parse(scheduledAt))) fail(`${label}.scheduledAt must be an ISO timestamp`);
    const status = normalizeGameStatus(rawGame.status);
    const homeProviderTeamId = nonEmpty(rawGame.homeProviderTeamId, `${label}.homeProviderTeamId`);
    const awayProviderTeamId = nonEmpty(rawGame.awayProviderTeamId, `${label}.awayProviderTeamId`);
    if (!teams.has(homeProviderTeamId)) fail(`${label} has unknown home team`);
    if (!teams.has(awayProviderTeamId)) fail(`${label} has unknown away team`);
    if (homeProviderTeamId === awayProviderTeamId) fail(`${label} home and away teams must differ`);
    const homeScore = nullableFinite(rawGame.homeScore, `${label}.homeScore`);
    const awayScore = nullableFinite(rawGame.awayScore, `${label}.awayScore`);
    if (status === 'final' && (homeScore === null || awayScore === null)) fail(`${label} final game must include both scores`);
    if (!Array.isArray(rawGame.playerLines)) fail(`${label}.playerLines must be an array`);
    const playerLines = rawGame.playerLines.map((rawLine, lineIndex) => {
      const normalized = normalizeLine(rawLine, {homeProviderTeamId, awayProviderTeamId}, index);
      const lineKey = `${providerGameId}|${normalized.providerPlayerId}`;
      if (lineIds.has(lineKey)) fail(`duplicate player line: ${lineKey}`);
      lineIds.add(lineKey);
      return normalized;
    });
    const payload = rawGame.payload ?? {};
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail(`${label}.payload must be an object`);
    batch.games.push({
      providerGameId,
      scheduledAt,
      status,
      homeProviderTeamId,
      awayProviderTeamId,
      homeScore,
      awayScore,
      sourceUrl: rawGame.sourceUrl == null ? null : nonEmpty(rawGame.sourceUrl, `${label}.sourceUrl`),
      payload,
      playerLines,
    });
  }
  return batch;
}

module.exports = {
  GAME_STATUSES,
  BASKETBALL_COUNT_KEYS,
  normalizeGameStatus,
  assertNormalizedNbaBatch,
};
