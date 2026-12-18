'use strict';

const {REGISTRY} = require('./competition-registry');

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function syncCompetitionRegistry(db, {now = new Date().toISOString()} = {}) {
  const stamp = new Date(now);
  if (!Number.isFinite(stamp.getTime())) throw new Error('now must be a valid timestamp');
  const updatedAt = stamp.toISOString();
  const insertCompetition = db.prepare(`INSERT INTO competitions
    (id, sport, competition_key, label, aliases_json, season_format, league, priority, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET label = excluded.label, aliases_json = excluded.aliases_json,
      season_format = excluded.season_format, league = excluded.league, priority = excluded.priority,
      active = excluded.active, updated_at = excluded.updated_at`);
  const insertRule = db.prepare(`INSERT INTO competition_rules (competition_id, rules_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(competition_id) DO UPDATE SET rules_json = excluded.rules_json, updated_at = excluded.updated_at`);
  const insertSource = db.prepare(`INSERT INTO competition_sources (competition_id, provider, external_key, active, config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(competition_id, provider) DO UPDATE SET external_key = excluded.external_key,
      active = excluded.active, config_json = competition_sources.config_json, updated_at = excluded.updated_at`);
  const insertCapability = db.prepare(`INSERT INTO competition_capabilities (competition_id, capability, status, details_json, updated_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(competition_id, capability) DO UPDATE SET status = excluded.status,
      details_json = excluded.details_json, updated_at = excluded.updated_at`);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const item of REGISTRY) {
      const id = `${item.sport}:${item.key}`;
      insertCompetition.run(id, item.sport, item.key, item.label, JSON.stringify(item.aliases), item.seasonFormat, item.league, item.priority, item.active ? 1 : 0, updatedAt, updatedAt);
      insertRule.run(id, JSON.stringify(item.rules || {}), updatedAt);
      for (const provider of item.providers || []) insertSource.run(id, provider, item.key, item.active ? 1 : 0, '{}', updatedAt);
      for (const capability of item.capabilities || []) insertCapability.run(id, capability, item.active ? 'supported' : 'unavailable', '{}', updatedAt);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  return {competitions: REGISTRY.length};
}

function listCompetitionCatalog(db, {sport = null, activeOnly = false, season = null} = {}) {
  const clauses = [];
  const params = [];
  if (sport) { clauses.push('c.sport = ?'); params.push(sport); }
  if (activeOnly) clauses.push('c.active = 1');
  const healthJoin = season
    ? 'LEFT JOIN competition_data_health h ON h.competition_id = c.id AND h.season = ?'
    : `LEFT JOIN (SELECT competition_id, season, status, coverage_json, checked_at,
        ROW_NUMBER() OVER (PARTITION BY competition_id ORDER BY checked_at DESC, season DESC) AS healthRank
      FROM competition_data_health) h ON h.competition_id = c.id AND h.healthRank = 1`;
  const rows = db.prepare(`SELECT c.id, c.sport, c.competition_key AS key, c.label, c.aliases_json AS aliasesJson,
      c.season_format AS seasonFormat, c.league, c.priority, c.active, c.created_at AS createdAt, c.updated_at AS updatedAt,
      r.rules_json AS rulesJson, h.status AS healthStatus, h.coverage_json AS coverageJson, h.checked_at AS healthCheckedAt
    FROM competitions c LEFT JOIN competition_rules r ON r.competition_id = c.id
      ${healthJoin}
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY c.priority ASC, c.label ASC`).all(...(season ? [season, ...params] : params));
  return rows.map(row => ({...row, active: Boolean(row.active), aliases: parseJson(row.aliasesJson, []), rules: parseJson(row.rulesJson, {}),
    health: row.healthStatus ? {status: row.healthStatus, coverage: parseJson(row.coverageJson, {}), checkedAt: row.healthCheckedAt} : null}));
}

function upsertCompetitionHealth(db, {competitionId, season, status = 'unknown', coverage = {}, checkedAt = new Date().toISOString()} = {}) {
  if (!competitionId || !season) throw new Error('competitionId and season are required');
  if (!['ready', 'partial', 'blocked', 'unknown'].includes(status)) throw new Error('competition health status is invalid');
  db.prepare(`INSERT INTO competition_data_health (competition_id, season, status, coverage_json, checked_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(competition_id, season) DO UPDATE SET status = excluded.status,
      coverage_json = excluded.coverage_json, checked_at = excluded.checked_at`).run(competitionId, season, status, JSON.stringify(coverage || {}), checkedAt);
  return listCompetitionCatalog(db, {season}).find(row => row.id === competitionId) || null;
}

module.exports = {listCompetitionCatalog, syncCompetitionRegistry, upsertCompetitionHealth};
