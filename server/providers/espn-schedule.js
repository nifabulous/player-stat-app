'use strict';

const {fetchWithTimeout} = require('./fetch-utils');

const DEFAULT_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard';
const DEFAULT_SUMMARY_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary';
const DEFAULT_ROSTER_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams';

function seasonLabel(season) {
  const value = String(season);
  return /^\d{4}$/.test(value) ? `${value}/${String((Number(value) + 1) % 100).padStart(2, '0')}` : value;
}

function startYear(season) {
  const match = String(season).match(/^(\d{4})/);
  if (!match) throw new Error(`invalid NBA season: ${season}`);
  return Number(match[1]);
}

function dateKey(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`startDate must be YYYY-MM-DD: ${value}`);
  return text.replaceAll('-', '');
}

function addDays(value, amount) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) throw new Error(`invalid startDate: ${value}`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function eventSourceUrl(event) {
  const link = Array.isArray(event?.links)
    ? event.links.find(item => Array.isArray(item.rel) && item.rel.includes('game') && typeof item.href === 'string')
    : null;
  return link?.href || null;
}

function canonicalTeamName(value) {
  const name = String(value || '').trim();
  return name === 'LA Clippers' ? 'Los Angeles Clippers' : name;
}

function numberValue(value) {
  const parsed = Number(String(value ?? '').replace(/,/g, '').trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function pairValue(value) {
  const match = String(value ?? '').trim().match(/^(\d+)\s*-\s*(\d+)$/);
  return match ? {made: Number(match[1]), attempted: Number(match[2])} : {made: null, attempted: null};
}

function statValue(keys, values, key, fallbackIndex = -1) {
  const index = Array.isArray(keys) ? keys.indexOf(key) : -1;
  const value = index >= 0 ? values[index] : fallbackIndex >= 0 ? values[fallbackIndex] : null;
  return value;
}

function firstStatValue(keys, values, names) {
  for (const name of names) {
    const value = statValue(keys, values, name);
    if (value !== null && value !== undefined && value !== '') return value;
  }
  return null;
}

function optionalNumberValue(value) {
  if (value === null || value === undefined || value === '') return undefined;
  return numberValue(value);
}

function eventStatus(event) {
  const status = event?.status?.type || event?.competitions?.[0]?.status?.type || {};
  const state = String(status.state || status.name || '').toLowerCase();
  if (status.completed || state === 'post' || state === 'final' || state.includes('final')) return 'final';
  if (state === 'in' || state === 'live' || state.includes('progress')) return 'live';
  if (state === 'pre' || state === 'scheduled' || state === 'pending') return 'scheduled';
  return null;
}

function scoreValue(competitor) {
  return numberValue(competitor?.score);
}

function normalizeEvent(event, {season, now} = {}) {
  if (!event || typeof event !== 'object') return null;
  const eventSeason = Number(event.season?.year ?? event.competitions?.[0]?.season?.year);
  if (Number.isFinite(eventSeason) && eventSeason !== startYear(season) + 1) return null;
  const scheduledAt = event.date || event.competitions?.[0]?.date || event.startDate;
  if (!scheduledAt || !Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) <= Date.parse(now)) return null;
  const status = eventStatus(event);
  if (status !== 'scheduled') return null;
  const competitors = event.competitions?.[0]?.competitors;
  if (!Array.isArray(competitors)) return null;
  const home = competitors.find(item => item.homeAway === 'home');
  const away = competitors.find(item => item.homeAway === 'away');
  const homeName = canonicalTeamName(home?.team?.displayName || home?.team?.name);
  const awayName = canonicalTeamName(away?.team?.displayName || away?.team?.name);
  if (!home?.id || !away?.id || !homeName || !awayName) return null;
  if (/^tbd$/i.test(homeName) || /^tbd$/i.test(awayName)) return null;
  const id = String(event.id || event.competitions?.[0]?.id || '');
  if (!id) return null;
  return {
    providerGameId: id,
    scheduledAt: new Date(scheduledAt).toISOString(),
    status: 'scheduled',
    homeProviderTeamId: String(home.id),
    awayProviderTeamId: String(away.id),
    homeScore: null,
    awayScore: null,
    sourceUrl: eventSourceUrl(event),
    payload: {id, date: scheduledAt, name: event.name || `${awayName} at ${homeName}`},
    playerLines: [],
    teams: [
      {providerTeamId: String(home.id), name: homeName, sourceUrl: null},
      {providerTeamId: String(away.id), name: awayName, sourceUrl: null},
    ],
  };
}

function normalizeFinalEvent(event, {season, now, summary} = {}) {
  if (!event || typeof event !== 'object') return null;
  const eventSeason = Number(event.season?.year ?? event.competitions?.[0]?.season?.year ?? summary?.header?.season?.year);
  if (Number.isFinite(eventSeason) && eventSeason !== startYear(season) + 1) return null;
  const scheduledAt = event.date || event.competitions?.[0]?.date || event.startDate || summary?.header?.competitions?.[0]?.date;
  if (!scheduledAt || !Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) > Date.parse(now)) return null;
  if (eventStatus(event) !== 'final') return null;
  const competitors = event.competitions?.[0]?.competitors || summary?.header?.competitions?.[0]?.competitors;
  if (!Array.isArray(competitors)) return null;
  const home = competitors.find(item => item.homeAway === 'home');
  const away = competitors.find(item => item.homeAway === 'away');
  const homeName = canonicalTeamName(home?.team?.displayName || home?.team?.name);
  const awayName = canonicalTeamName(away?.team?.displayName || away?.team?.name);
  if (!home?.id || !away?.id || !homeName || !awayName) return null;
  const id = String(event.id || event.competitions?.[0]?.id || summary?.header?.competitions?.[0]?.id || '');
  if (!id) return null;
  const summaryCompetitors = summary?.header?.competitions?.[0]?.competitors || [];
  const scoreFor = (competitor, fallback) => scoreValue(summaryCompetitors.find(item => String(item.id) === String(competitor.id)) || competitor) ?? fallback;
  const homeScore = scoreFor(home, null);
  const awayScore = scoreFor(away, null);
  if (homeScore === null || awayScore === null) return null;
  const playerLines = normalizeSummaryPlayers(summary, {homeId: String(home.id), awayId: String(away.id), eventId: id});
  return {
    providerGameId: id,
    scheduledAt: new Date(scheduledAt).toISOString(),
    status: 'final',
    homeProviderTeamId: String(home.id),
    awayProviderTeamId: String(away.id),
    homeScore,
    awayScore,
    sourceUrl: eventSourceUrl(event),
    payload: {id, date: scheduledAt, name: event.name || `${awayName} at ${homeName}`, source: 'espn-summary'},
    playerLines,
    teams: [
      {providerTeamId: String(home.id), name: homeName, sourceUrl: null},
      {providerTeamId: String(away.id), name: awayName, sourceUrl: null},
    ],
  };
}

function normalizeSummaryPlayers(summary, {homeId, awayId} = {}) {
  const lines = [];
  for (const group of summary?.boxscore?.players || []) {
    const providerTeamId = String(group.team?.id || '');
    if (providerTeamId !== homeId && providerTeamId !== awayId) continue;
    const block = Array.isArray(group.statistics) ? group.statistics.find(item => Array.isArray(item.athletes)) : null;
    if (!block) continue;
    const keys = block.keys || [];
    for (const row of block.athletes || []) {
      const athlete = row?.athlete || {};
      const didNotPlay = row?.didNotPlay === true;
      const values = Array.isArray(row?.stats) ? row.stats : [];
      const minutes = didNotPlay ? 0 : numberValue(statValue(keys, values, 'minutes'));
      if ((!didNotPlay && (minutes === null || minutes < 0)) || !athlete.id || !athlete.displayName) continue;
      const fg = pairValue(statValue(keys, values, 'fieldGoalsMade-fieldGoalsAttempted'));
      const three = pairValue(statValue(keys, values, 'threePointFieldGoalsMade-threePointFieldGoalsAttempted'));
      const ft = pairValue(statValue(keys, values, 'freeThrowsMade-freeThrowsAttempted'));
      const points = numberValue(statValue(keys, values, 'points'));
      const personalFouls = optionalNumberValue(firstStatValue(keys, values, ['personalFouls', 'fouls', 'foulsCommitted']));
      const firstQuarterPoints = optionalNumberValue(firstStatValue(keys, values, ['firstQuarterPoints', 'period1Points', 'q1Points', 'pointsFirstQuarter']));
      lines.push({
        providerPlayerId: String(athlete.id),
        providerName: String(athlete.displayName),
        providerTeamId,
        birthDate: null,
        started: row.starter === true,
        rawPosition: athlete.position?.abbreviation || null,
        positionEvidence: null,
        minutes: Math.round(minutes),
        points: didNotPlay ? 0 : points,
        played: !didNotPlay,
        availabilityStatus: didNotPlay ? 'did-not-play' : 'played',
        notPlayedReason: didNotPlay ? (row.reason || null) : null,
        counts: {
          // A DNP is a roster appearance, not a game played.
          gp: didNotPlay ? 0 : 1,
          min: Math.round(minutes),
          fga: fg.attempted,
          fgm: fg.made,
          tpa: three.attempted,
          tpm: three.made,
          fta: ft.attempted,
          ftm: ft.made,
          reb: numberValue(statValue(keys, values, 'rebounds')),
          ast: numberValue(statValue(keys, values, 'assists')),
          stl: numberValue(statValue(keys, values, 'steals')),
          blk: numberValue(statValue(keys, values, 'blocks')),
          tov: numberValue(statValue(keys, values, 'turnovers')),
          ...(personalFouls === undefined ? {} : {pf: personalFouls}),
          ...(firstQuarterPoints === undefined ? {} : {q1pts: firstQuarterPoints}),
        },
        rating: null,
        sourceUrl: Array.isArray(athlete.links) ? athlete.links[0]?.href || null : null,
      });
    }
  }
  return lines;
}

function rosterAthletes(body) {
  if (Array.isArray(body?.athletes)) {
    return body.athletes.flatMap(entry => Array.isArray(entry?.items) ? entry.items : [entry]);
  }
  if (Array.isArray(body?.roster)) return body.roster;
  return [];
}

async function fetchRosterPositionRows({fetchImpl, rosterBaseUrl, teamIds, now}) {
  const rows = [];
  const seen = new Set();
  for (const providerTeamId of [...teamIds].sort()) {
    const url = new URL(`${providerTeamId}/roster`, `${String(rosterBaseUrl).replace(/\/$/, '')}/`);
    const response = await fetchWithTimeout(fetchImpl, url);
    if (!response?.ok) throw new Error(`ESPN roster returned HTTP ${response?.status || 'error'} for ${providerTeamId}`);
    const body = await response.json();
    for (const athlete of rosterAthletes(body)) {
      const providerPlayerId = String(athlete?.id || athlete?.athlete?.id || '');
      const providerName = String(athlete?.displayName || athlete?.fullName || athlete?.athlete?.displayName || athlete?.athlete?.fullName || '').trim();
      const position = athlete?.position || athlete?.athlete?.position || {};
      const rawPosition = String(position.abbreviation || '').trim();
      if (!providerPlayerId || !providerName || !rawPosition) continue;
      const key = `${providerTeamId}|${providerPlayerId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const links = athlete?.links || athlete?.athlete?.links;
      const sourceUrl = Array.isArray(links) ? links[0]?.href || null : null;
      rows.push({
        providerPlayerId,
        providerName,
        providerTeamId,
        rawPosition,
        sourceUrl,
        positionEvidence: {source: 'official', rawPosition, sourceUrl, retrievedAt: now},
      });
    }
  }
  return rows;
}

async function fetchEspnScheduleBatch({
  fetchImpl = globalThis.fetch,
  baseUrl = DEFAULT_BASE_URL,
  summaryBaseUrl = DEFAULT_SUMMARY_BASE_URL,
  season = '2026',
  startDate = null,
  days = 14,
  lookbackDays = 0,
  rosterBaseUrl = DEFAULT_ROSTER_BASE_URL,
  includePositionEvidence = false,
  now = new Date().toISOString(),
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('ESPN schedule fetch requires fetch');
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error('ESPN schedule days must be between 1 and 90');
  if (!Number.isInteger(lookbackDays) || lookbackDays < 0 || lookbackDays > 14) throw new Error('ESPN schedule lookback days must be between 0 and 14');
  const normalizedSeason = seasonLabel(season);
  const firstDate = startDate || new Date(now).toISOString().slice(0, 10);
  dateKey(firstDate);
  const games = new Map();
  const teams = new Map();
  for (let offset = -lookbackDays; offset < days; offset++) {
    const calendarDate = addDays(firstDate, offset);
    const url = new URL(baseUrl);
    url.searchParams.set('dates', dateKey(calendarDate));
    url.searchParams.set('limit', '1000');
    const response = await fetchWithTimeout(fetchImpl, url);
    if (!response?.ok) throw new Error(`ESPN schedule returned HTTP ${response?.status || 'error'}`);
    const body = await response.json();
    if (!body || typeof body !== 'object' || !Array.isArray(body.events)) throw new Error('ESPN schedule response has no events array');
    for (const event of body.events) {
      const status = eventStatus(event);
      let normalized = null;
      if (status === 'final') {
        const id = String(event.id || event.competitions?.[0]?.id || '');
        if (id) {
          const summaryUrl = new URL(summaryBaseUrl);
          summaryUrl.searchParams.set('event', id);
          const summaryResponse = await fetchWithTimeout(fetchImpl, summaryUrl);
          if (!summaryResponse?.ok) throw new Error(`ESPN summary returned HTTP ${summaryResponse?.status || 'error'} for ${id}`);
          const summary = await summaryResponse.json();
          normalized = normalizeFinalEvent(event, {season, now, summary});
        }
      } else {
        normalized = normalizeEvent(event, {season, now});
      }
      if (!normalized || games.has(normalized.providerGameId)) continue;
      games.set(normalized.providerGameId, normalized);
      for (const team of normalized.teams || []) teams.set(team.providerTeamId, team);
    }
  }
  const positionRows = includePositionEvidence
    ? await fetchRosterPositionRows({fetchImpl, rosterBaseUrl, teamIds: teams.keys(), now})
    : [];
  return {
    sport: 'basketball',
    league: 'NBA',
    season: normalizedSeason,
    provider: 'espn-schedule',
    fetchedAt: now,
    requestedDate: null,
    positionRows,
    teams: [...teams.values()],
    games: [...games.values()].map(({teams: _teams, ...game}) => game),
  };
}

module.exports = {DEFAULT_BASE_URL, DEFAULT_SUMMARY_BASE_URL, DEFAULT_ROSTER_BASE_URL, seasonLabel, fetchEspnScheduleBatch, fetchRosterPositionRows, normalizeSummaryPlayers};
