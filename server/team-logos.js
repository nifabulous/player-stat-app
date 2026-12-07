'use strict';

const {fetchWithTimeout} = require('./providers/fetch-utils');

const DEFAULT_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=100';

function iso(value, label) {
  const text = String(value || '');
  if (!text || !Number.isFinite(Date.parse(text))) throw new Error(`${label} must be an ISO timestamp`);
  return new Date(text).toISOString();
}

function responseTeams(payload) {
  return payload?.sports?.flatMap(sport => sport.leagues?.flatMap(league => league.teams || []) || []) || [];
}

function teamRecord(value) {
  const team = value?.team || value;
  const id = String(team?.id || '');
  const name = String(team?.displayName || team?.name || '').trim();
  const logos = Array.isArray(team?.logos) ? team.logos : [];
  const logo = logos.find(item => Array.isArray(item?.rel) && item.rel.includes('default')) || logos.find(item => item?.href);
  const logoUrl = String(logo?.href || '').trim();
  const source = Array.isArray(team?.links)
    ? (team.links.find(item => Array.isArray(item?.rel) && item.rel.includes('team')) || team.links.find(item => item?.href))
    : null;
  return id && name && logoUrl ? {id, name, logoUrl, sourceUrl: source?.href || null} : null;
}

function canonicalTeam(db, {providerTeamId, name, season}) {
  const alias = db.prepare(`SELECT canonical_team_id AS teamId FROM team_aliases
    WHERE provider = 'espn-schedule' AND provider_team_id = ? AND season = ?`).get(providerTeamId, season);
  if (alias) return alias.teamId;
  return db.prepare(`SELECT id AS teamId FROM canonical_teams
    WHERE sport = 'basketball' AND league = 'NBA' AND lower(name) = lower(?)`).get(name)?.teamId || null;
}

async function fetchEspnTeamLogos({db, season = '2026/27', baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch, now = new Date().toISOString()} = {}) {
  const capturedAt = iso(now, 'now');
  if (typeof fetchImpl !== 'function') throw new Error('fetch implementation is required');
  const response = await fetchWithTimeout(fetchImpl, baseUrl, {headers: {'accept': 'application/json'}}, {timeoutMs: 15000});
  if (!response.ok) throw new Error(`team logo response status ${response.status}`);
  const payload = await response.json();
  const records = responseTeams(payload).map(teamRecord).filter(Boolean);
  const upsert = db.prepare(`INSERT INTO team_logos (team_id, provider, logo_url, source_url, captured_at, payload_json)
    VALUES (?, 'espn', ?, ?, ?, ?)
    ON CONFLICT(team_id, provider) DO UPDATE SET logo_url = excluded.logo_url, source_url = excluded.source_url,
      captured_at = excluded.captured_at, payload_json = excluded.payload_json`);
  let matched = 0;
  let skipped = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const record of records) {
      const teamId = canonicalTeam(db, {providerTeamId: record.id, name: record.name, season});
      if (!teamId) { skipped++; continue; }
      upsert.run(teamId, record.logoUrl, record.sourceUrl, capturedAt, JSON.stringify(record));
      matched++;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {provider: 'espn', matched, skipped, logos: matched};
}

function listTeamLogos(db, {sport = 'basketball', league = 'NBA'} = {}) {
  return db.prepare(`SELECT tl.team_id AS teamId, t.name AS teamName, tl.provider, tl.logo_url AS logoUrl,
      tl.source_url AS sourceUrl, tl.captured_at AS capturedAt
    FROM team_logos tl JOIN canonical_teams t ON t.id = tl.team_id
    WHERE t.sport = ? AND t.league = ? ORDER BY t.name, tl.provider`).all(sport, league).map(row => ({...row}));
}

module.exports = {DEFAULT_BASE_URL, fetchEspnTeamLogos, listTeamLogos, responseTeams, teamRecord};
