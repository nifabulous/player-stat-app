'use strict';

const {fetchWithTimeout} = require('../fetch-utils');
const {HistoryImportError} = require('../../history');

const DEFAULT_BASE_URL = 'https://api-live.euroleague.net';
const COMPETITION_CODE = 'E';

const EUROLEAGUE_CAPABILITIES = Object.freeze({
  provider: 'euroleague-api',
  competitionId: 'euroleague',
  league: 'EuroLeague',
  requiresPaidKey: false,
  supported: Object.freeze([
    'fixtures',
    'team-stats',
    'player-boxscores',
    'rosters',
    'starting-lineups',
    'period-scores',
    'personal-fouls',
  ]),
  unsupported: Object.freeze([
    'injuries',
    'market-quotes',
  ]),
  notes: 'Official EuroLeague public API supplies schedule, rosters, starting five, period scores, and box scores including fouls; injury availability and market odds require external sources.',
});

function getEuroLeagueProviderCapabilities() {
  return EUROLEAGUE_CAPABILITIES;
}

function seasonLabel(season) {
  const raw = String(season ?? '').trim();
  const codeMatch = /^E(\d{4})$/i.exec(raw);
  const slashMatch = /^(\d{4})\/(\d{2})$/.exec(raw);
  const year = codeMatch ? codeMatch[1] : slashMatch ? slashMatch[1] : /^\d{4}$/.test(raw) ? raw : null;
  if (!year) throw new HistoryImportError(`Invalid EuroLeague season "${season}"`);
  const expectedSuffix = String((Number(year) + 1) % 100).padStart(2, '0');
  if (slashMatch && slashMatch[2] !== expectedSuffix) {
    throw new HistoryImportError(`Invalid EuroLeague season "${season}"`);
  }
  return `${year}/${expectedSuffix}`;
}

function toEuroLeagueSeasonCode(season) {
  const label = seasonLabel(season);
  return `${COMPETITION_CODE}${label.slice(0, 4)}`;
}

function parseMinutes(raw, unit = 'minutes') {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return Math.round(unit === 'seconds' ? raw / 60 : raw);
  }
  const text = String(raw).trim();
  if (!text || text === '-' || text.toUpperCase() === 'DNP') return 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const numeric = Number(text);
    return Math.round(unit === 'seconds' ? numeric / 60 : numeric);
  }
  const match = /^(\d+):(\d{1,2})$/.exec(text);
  return match ? Math.round(Number(match[1]) + Number(match[2]) / 60) : null;
}

function hasPositivePlayTime(raw, unit = 'minutes') {
  if (raw === null || raw === undefined || raw === '') return false;
  const text = String(raw).trim();
  if (!text || text === '-' || text.toUpperCase() === 'DNP') return false;
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) > 0;
  const match = /^(\d+):(\d{1,2})$/.exec(text);
  if (match) return Number(match[1]) > 0 || Number(match[2]) > 0;
  return Number(parseMinutes(raw, unit) || 0) > 0;
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function countOrZero(value) {
  const number = finiteOrNull(value);
  return number === null ? 0 : number;
}

function normalizedPosition(playerRaw) {
  const text = String(playerRaw?.positionName || playerRaw?.position || '').trim().toLowerCase();
  if (text === 'center' || text === 'c') return 'C';
  if (text === 'power forward' || text === 'pf') return 'PF';
  if (text === 'small forward' || text === 'sf') return 'SF';
  if (text === 'shooting guard' || text === 'sg') return 'SG';
  if (text === 'point guard' || text === 'pg') return 'PG';
  return null;
}

function normalizeGameStatus(raw) {
  if (raw === true || String(raw).toLowerCase() === 'final' || String(raw).toLowerCase() === 'played') return 'final';
  const text = String(raw ?? '').trim().toLowerCase();
  if (['live', 'playing', 'in_progress', 'inprogress'].includes(text)) return 'live';
  if (['postponed', 'delayed'].includes(text)) return 'postponed';
  if (['cancelled', 'canceled', 'abandoned'].includes(text)) return 'cancelled';
  return 'scheduled';
}

function normalizeTeamRef(team, fallbackId = null) {
  const source = team?.club || team?.team || team || {};
  const code = String(source.code || source.tvCode || source.id || team?.code || team?.tvCode || team?.id || fallbackId || '').trim().toUpperCase();
  const name = String(source.name || source.clubName || source.shortName || team?.name || team?.clubName || team?.shortName || code).trim();
  if (!code || !name) throw new HistoryImportError('EuroLeague team record is incomplete');
  return {
    providerTeamId: `euroleague-team-${code}`,
    code,
    name,
    sourceUrl: team?.url || null,
  };
}

function partialValues(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  const values = ['partials1', 'partials2', 'partials3', 'partials4'].map(key => finiteOrNull(raw[key]));
  const extras = raw.extraPeriods;
  if (Array.isArray(extras)) values.push(...extras.map(finiteOrNull));
  else if (extras && typeof extras === 'object') values.push(...Object.values(extras).map(finiteOrNull));
  return values;
}

function parseEuroLeagueSchedule(payload, {season} = {}) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.games) ? payload.games : null;
  if (!list) throw new HistoryImportError('EuroLeague schedule payload must be an array of games');
  const teamsById = new Map();
  const games = [];

  for (const item of list) {
    const gameCode = item.gameCode ?? item.code ?? item.id;
    const scheduledAt = item.utcDate || item.date || item.scheduledAt;
    const homeRaw = item.home || item.local || item.homeTeam;
    const awayRaw = item.away || item.road || item.awayTeam;
    if (gameCode === undefined || gameCode === null || !scheduledAt || !homeRaw || !awayRaw) {
      throw new HistoryImportError('EuroLeague schedule item is missing required game fields');
    }
    const home = normalizeTeamRef(homeRaw);
    const away = normalizeTeamRef(awayRaw);
    teamsById.set(home.providerTeamId, home);
    teamsById.set(away.providerTeamId, away);

    const status = normalizeGameStatus(item.played ?? item.status);
    const homeScore = finiteOrNull(item.homeScore ?? homeRaw.score);
    const awayScore = finiteOrNull(item.awayScore ?? awayRaw.score);
    const periodScores = item.partials || item.periodScores || (homeRaw.partials && awayRaw.partials ? {
      home: partialValues(homeRaw.partials),
      away: partialValues(awayRaw.partials),
    } : null);

    games.push({
      providerGameId: `euroleague-${toEuroLeagueSeasonCode(season)}-${String(gameCode)}`,
      gameCode: String(gameCode),
      scheduledAt: new Date(scheduledAt).toISOString(),
      status,
      homeProviderTeamId: home.providerTeamId,
      awayProviderTeamId: away.providerTeamId,
      homeScore: status === 'final' || status === 'live' ? homeScore : null,
      awayScore: status === 'final' || status === 'live' ? awayScore : null,
      periodScores,
      sourceUrl: item.url || null,
      payload: item,
      playerLines: [],
    });
  }

  return {
    season: seasonLabel(season),
    seasonCode: toEuroLeagueSeasonCode(season),
    teams: [...teamsById.values()],
    games,
  };
}

function parsePlayerStatRow(row, teamId, gameSourceUrl = null) {
  const stats = row.stats || row;
  const playerRaw = row.player || stats.player || row;
  const rawId = playerRaw.person?.code || playerRaw.playerId || playerRaw.code || playerRaw.id;
  const name = String(playerRaw.person?.name || playerRaw.name || playerRaw.playerName || '').trim();
  if (!rawId || !name) throw new HistoryImportError('EuroLeague player boxscore row is missing identity');

  const hasTimePlayed = stats.timePlayed !== null && stats.timePlayed !== undefined && stats.timePlayed !== '';
  const rawMin = hasTimePlayed ? stats.timePlayed : (stats.minutes ?? stats.min);
  const minutes = parseMinutes(rawMin, hasTimePlayed ? 'seconds' : 'minutes');
  const timeUnit = stats.timePlayed !== undefined ? 'seconds' : 'minutes';
  const played = row.played === false || stats.played === false || String(rawMin || '').toUpperCase() === 'DNP'
    ? false
    : (hasPositivePlayTime(rawMin, timeUnit) || countOrZero(stats.points ?? stats.valuation) > 0);

  const fga2 = countOrZero(stats.fieldGoalsAttempted2);
  const fgm2 = countOrZero(stats.fieldGoalsMade2);
  const tpa = countOrZero(stats.fieldGoalsAttempted3 ?? stats.threePointersAttempted);
  const tpm = countOrZero(stats.fieldGoalsMade3 ?? stats.threePointersMade);
  const fga = finiteOrNull(stats.fieldGoalsAttemptedTotal ?? stats.fga) ?? (fga2 + tpa);
  const fgm = finiteOrNull(stats.fieldGoalsMadeTotal ?? stats.fgm) ?? (fgm2 + tpm);
  const fta = countOrZero(stats.freeThrowsAttempted ?? stats.fta);
  const ftm = countOrZero(stats.freeThrowsMade ?? stats.ftm);
  const pf = finiteOrNull(stats.foulsCommited ?? stats.foulsCommitted ?? stats.pf);

  const counts = {
    gp: played ? 1 : 0,
    min: minutes ?? 0,
    fga,
    fgm,
    tpa,
    tpm,
    fta,
    ftm,
    reb: countOrZero(stats.totalRebounds ?? stats.rebounds ?? stats.reb),
    ast: countOrZero(stats.assistances ?? stats.assists ?? stats.ast),
    stl: countOrZero(stats.steals ?? stats.stl),
    blk: countOrZero(stats.blocksFavour ?? stats.blocks ?? stats.blk),
    tov: countOrZero(stats.turnovers ?? stats.tov),
  };
  if (pf !== null) counts.pf = pf;

  return {
    providerPlayerId: `euroleague-player-${String(rawId).trim()}`,
    providerName: name,
    providerTeamId: teamId,
    birthDate: playerRaw.person?.birthDate || playerRaw.birthDate || null,
    played,
    availabilityStatus: played ? 'played' : 'did-not-play',
    started: stats.startFive === true || stats.isStarter === true ? true : stats.startFive === false || stats.isStarter === false ? false : null,
    rawPosition: normalizedPosition(row) || normalizedPosition(playerRaw) || normalizedPosition(playerRaw.person) || null,
    positionEvidence: null,
    minutes: minutes ?? 0,
    points: finiteOrNull(stats.points ?? stats.pts) ?? (played ? 0 : 0),
    counts,
    rating: finiteOrNull(stats.valuation ?? stats.pir),
    sourceUrl: row.url || gameSourceUrl,
  };
}

function parseEuroLeagueBoxscore(payload, {homeProviderTeamId, awayProviderTeamId, sourceUrl = null} = {}) {
  const localBlock = payload?.local || payload?.home || payload?.stats?.local;
  const roadBlock = payload?.road || payload?.away || payload?.stats?.road;
  if (!localBlock || !roadBlock) {
    throw new HistoryImportError('EuroLeague boxscore payload is missing home or away team stats');
  }
  const homePlayers = Array.isArray(localBlock.players) ? localBlock.players : [];
  const awayPlayers = Array.isArray(roadBlock.players) ? roadBlock.players : [];
  const homeLines = homePlayers.map(row => parsePlayerStatRow(row, homeProviderTeamId, sourceUrl));
  const awayLines = awayPlayers.map(row => parsePlayerStatRow(row, awayProviderTeamId, sourceUrl));
  return [...homeLines, ...awayLines];
}

function parseEuroLeagueRoster(payload, {providerTeamId} = {}) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.players) ? payload.players : Array.isArray(payload?.data) ? payload.data : null;
  if (!list) throw new HistoryImportError('EuroLeague roster payload must be an array');
  return list.map(item => {
    const person = item.person || item;
    const rawId = person.code || item.playerId || item.code || item.id;
    const name = String(person.name || item.name || '').trim();
    if (!rawId || !name) throw new HistoryImportError('EuroLeague roster entry is missing player identity');
    return {
      providerPlayerId: `euroleague-player-${String(rawId).trim()}`,
      providerName: name,
      providerTeamId: providerTeamId || null,
      rawPosition: item.position || person.position || null,
      birthDate: person.birthDate ? String(person.birthDate).slice(0, 10) : null,
      active: item.active !== false,
    };
  });
}

// Attaches one game's player lines. Throws when a final has no usable box score.
function buildEuroLeagueGame(game, boxscoresByGameCode) {
  const boxPayload = boxscoresByGameCode[game.gameCode] || boxscoresByGameCode[game.providerGameId] || null;
  const playerLines = boxPayload
    ? parseEuroLeagueBoxscore(boxPayload, {
      homeProviderTeamId: game.homeProviderTeamId,
      awayProviderTeamId: game.awayProviderTeamId,
      sourceUrl: game.sourceUrl,
    })
    : [];
  if (game.status === 'final') {
    if (!playerLines.length) {
      throw new HistoryImportError(`EuroLeague final game ${game.providerGameId} has no player boxscore`);
    }
    const homeSum = playerLines.filter(line => line.providerTeamId === game.homeProviderTeamId && line.played !== false)
      .reduce((sum, line) => sum + (line.points ?? 0), 0);
    const awaySum = playerLines.filter(line => line.providerTeamId === game.awayProviderTeamId && line.played !== false)
      .reduce((sum, line) => sum + (line.points ?? 0), 0);
    if (homeSum !== game.homeScore || awaySum !== game.awayScore) {
      throw new HistoryImportError(`EuroLeague final game ${game.providerGameId} player points do not reconcile to team score`);
    }
  }
  return {...game, playerLines};
}

// isolateBoxscoreErrors drops a bad game into failedGames instead of rejecting the whole batch.
function buildEuroLeagueBatch({schedulePayload, boxscoresByGameCode = {}, season, fetchedAt = new Date().toISOString(), isolateBoxscoreErrors = false} = {}) {
  const parsedSchedule = parseEuroLeagueSchedule(schedulePayload, {season});
  const failedGames = [];
  const games = parsedSchedule.games.flatMap(game => {
    try {
      return [buildEuroLeagueGame(game, boxscoresByGameCode)];
    } catch (error) {
      if (!isolateBoxscoreErrors) throw error;
      failedGames.push({gameCode: game.gameCode, providerGameId: game.providerGameId, error: error.message});
      return [];
    }
  });

  return {
    sport: 'basketball',
    league: 'EuroLeague',
    competitionId: 'euroleague',
    season: parsedSchedule.season,
    provider: 'euroleague-api',
    fetchedAt,
    teams: parsedSchedule.teams,
    games,
    ...(isolateBoxscoreErrors ? {failedGames} : {}),
  };
}

const DEFAULT_RETRY_DELAY_MS = 250;

function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchJson(url, {fetchImpl = globalThis.fetch, maxRetries = 2, retryDelayMs = DEFAULT_RETRY_DELAY_MS, sleep = defaultSleep} = {}) {
  let attempt = 0;
  while (true) {
    const response = await fetchWithTimeout(fetchImpl, url, {headers: {Accept: 'application/json'}});
    if (response.ok) return response.json();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= maxRetries) {
      throw new HistoryImportError(`EuroLeague API request failed (${response.status}) for ${url}`);
    }
    attempt += 1;
    await sleep(retryDelayMs * attempt);
  }
}

async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, Math.floor(concurrency || 1));
  const results = new Array(items.length);
  let cursor = 0;
  async function runWorker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, () => runWorker()));
  return results;
}

async function fetchEuroLeagueSchedule({season, baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, maxRetries = 2, retryDelayMs = DEFAULT_RETRY_DELAY_MS, sleep = defaultSleep} = {}) {
  const seasonCode = toEuroLeagueSeasonCode(season);
  return fetchJson(`${baseUrl}/v2/competitions/${COMPETITION_CODE}/seasons/${seasonCode}/games`, {fetchImpl, maxRetries, retryDelayMs, sleep});
}

async function fetchEuroLeagueBoxscore({season, gameCode, baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, maxRetries = 2, retryDelayMs = DEFAULT_RETRY_DELAY_MS, sleep = defaultSleep} = {}) {
  const seasonCode = toEuroLeagueSeasonCode(season);
  return fetchJson(`${baseUrl}/v3/competitions/${COMPETITION_CODE}/seasons/${seasonCode}/games/${encodeURIComponent(String(gameCode))}/stats`, {fetchImpl, maxRetries, retryDelayMs, sleep});
}

async function fetchEuroLeagueBatch({
  season,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  now = () => new Date(),
  fromDate = null,
  toDate = null,
  gameCodes = null,
  maxFinalGames = null,
  concurrency = 4,
  maxRetries = 2,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  sleep = defaultSleep,
  failFast = false,
  gameFilter = null,
  isolateBoxscoreErrors = false,
} = {}) {
  const schedulePayload = await fetchEuroLeagueSchedule({season, baseUrl, fetchImpl, maxRetries, retryDelayMs, sleep});
  const parsed = parseEuroLeagueSchedule(schedulePayload, {season});
  const allowedCodes = Array.isArray(gameCodes) ? new Set(gameCodes.map(code => String(code))) : null;
  const fromMs = fromDate ? Date.parse(fromDate) : null;
  const toMs = toDate ? Date.parse(toDate) : null;

  const filteredGames = parsed.games.filter(game => {
    if (allowedCodes && !allowedCodes.has(game.gameCode)) return false;
    const gameMs = Date.parse(game.scheduledAt);
    if (Number.isFinite(fromMs) && gameMs < fromMs) return false;
    if (Number.isFinite(toMs) && gameMs > toMs) return false;
    return !gameFilter || gameFilter(game);
  });

  let finalGames = filteredGames.filter(game => game.status === 'final');
  if (Number.isInteger(maxFinalGames) && maxFinalGames >= 0) {
    finalGames = finalGames.slice(0, maxFinalGames);
  }

  const boxscoresByGameCode = {};
  const failedGames = [];
  await mapWithConcurrency(finalGames, concurrency, async game => {
    try {
      boxscoresByGameCode[game.gameCode] = await fetchEuroLeagueBoxscore({
        season,
        gameCode: game.gameCode,
        baseUrl,
        fetchImpl,
        maxRetries,
        retryDelayMs,
        sleep,
      });
    } catch (error) {
      if (failFast) throw error;
      failedGames.push({gameCode: game.gameCode, providerGameId: game.providerGameId, error: error.message});
    }
  });

  // The builder gets only these rows, never the whole schedule, so games outside the filter are not imported.
  const includedGames = filteredGames.filter(game => game.status !== 'final' || Object.hasOwn(boxscoresByGameCode, game.gameCode));
  const filteredSchedulePayload = includedGames.map(game => game.payload);
  const batch = buildEuroLeagueBatch({
    schedulePayload: filteredSchedulePayload,
    boxscoresByGameCode,
    season,
    fetchedAt: now().toISOString(),
    isolateBoxscoreErrors,
  });
  return {
    ...batch,
    ...(gameFilter ? {teams: parsed.teams} : {}),
    failedGames: [...failedGames, ...(batch.failedGames || [])],
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  getEuroLeagueProviderCapabilities,
  seasonLabel,
  toEuroLeagueSeasonCode,
  parseMinutes,
  parseEuroLeagueSchedule,
  parseEuroLeagueBoxscore,
  parseEuroLeagueRoster,
  buildEuroLeagueBatch,
  fetchEuroLeagueSchedule,
  fetchEuroLeagueBoxscore,
  fetchEuroLeagueBatch,
};
