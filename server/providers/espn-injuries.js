'use strict';

const {fetchWithTimeout} = require('./fetch-utils');

const DEFAULT_INJURIES_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries';

function seasonLabel(season) {
  const value = String(season);
  return /^\d{4}$/.test(value) ? `${value}/${String((Number(value) + 1) % 100).padStart(2, '0')}` : value;
}

function statusValue(value) {
  const normalized = String(value || '').trim().toLowerCase().replaceAll('_', '-').replace(/\s+/g, '-');
  return ['out', 'day-to-day', 'questionable', 'doubtful', 'probable', 'available'].includes(normalized) ? normalized : 'unknown';
}

function availabilityValue(status) {
  if (status === 'out') return 'out';
  if (['day-to-day', 'questionable', 'doubtful'].includes(status)) return 'questionable';
  if (['probable', 'available'].includes(status)) return 'available';
  return 'unknown';
}

function athleteLink(athlete) {
  const link = Array.isArray(athlete?.links)
    ? athlete.links.find(item => Array.isArray(item.rel) && item.rel.includes('playercard') && typeof item.href === 'string')
      || athlete.links.find(item => typeof item.href === 'string')
    : null;
  return link?.href || null;
}

function athleteId(athlete) {
  if (athlete?.id != null) return String(athlete.id);
  const href = athleteLink(athlete);
  const match = href?.match(/\/id\/(\d+)/);
  return match ? match[1] : null;
}

function normalizeEspnInjuries(body, {now = new Date().toISOString()} = {}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.injuries)) throw new Error('ESPN injuries response has no injuries array');
  const observedAt = Number.isFinite(Date.parse(body.timestamp || '')) ? new Date(body.timestamp).toISOString() : now;
  const seasonYear = Number(body.season?.year);
  const season = Number.isFinite(seasonYear) ? seasonLabel(seasonYear - 1) : seasonLabel(now.slice(0, 4));
  const injuries = [];
  for (const teamBlock of body.injuries) {
    const providerTeamId = teamBlock?.id == null ? null : String(teamBlock.id);
    const providerTeamName = String(teamBlock?.displayName || teamBlock?.name || '').trim() || null;
    for (const injury of teamBlock?.injuries || []) {
      const athlete = injury?.athlete || {};
      const providerPlayerId = athleteId(athlete);
      if (injury?.id == null || providerPlayerId === null || !athlete.displayName) continue;
      const reportedStatus = statusValue(injury.status);
      const details = injury.details || {};
      const detail = [details.type, details.detail, details.location, details.side].filter(Boolean).join(', ') || null;
      injuries.push({
        providerInjuryId: String(injury.id),
        providerPlayerId,
        providerName: String(athlete.displayName),
        providerTeamId: athlete.team?.id == null ? providerTeamId : String(athlete.team.id),
        providerTeamName: String(athlete.team?.displayName || providerTeamName || '').trim() || providerTeamName,
        reportedStatus,
        availabilityStatus: availabilityValue(reportedStatus),
        injuryDate: injury.date || null,
        shortComment: injury.shortComment || null,
        longComment: injury.longComment || null,
        detail,
        returnDate: details.returnDate || null,
        sourceUrl: athleteLink(athlete),
        payload: injury,
      });
    }
  }
  return {sport: 'basketball', league: 'NBA', season, provider: 'espn-injuries', sourceUrl: DEFAULT_INJURIES_URL, observedAt, injuries};
}

async function fetchEspnInjuryReport({fetchImpl = globalThis.fetch, baseUrl = DEFAULT_INJURIES_URL, now = new Date().toISOString()} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('ESPN injuries fetch requires fetch');
  const response = await fetchWithTimeout(fetchImpl, baseUrl, {headers: {accept: 'application/json'}});
  if (!response?.ok) throw new Error(`ESPN injuries returned HTTP ${response?.status || 'error'}`);
  return {...normalizeEspnInjuries(await response.json(), {now}), sourceUrl: baseUrl};
}

module.exports = {DEFAULT_INJURIES_URL, normalizeEspnInjuries, fetchEspnInjuryReport, availabilityValue};
