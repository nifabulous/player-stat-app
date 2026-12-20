'use strict';

const {AVAILABILITY_FRESHNESS_HOURS} = require('./nba-availability');

function loadSpecialistAvailabilityResolver(db, {
  season,
  asOf,
  sport = 'basketball',
  league = 'NBA',
  gameIds = [],
  maxAgeHours = AVAILABILITY_FRESHNESS_HOURS,
} = {}) {
  const cutoff = new Date(asOf).toISOString();
  const minObserved = new Date(Date.parse(cutoff) - maxAgeHours * 60 * 60 * 1000).toISOString();
  const reportByPlayer = new Map();
  const reports = db.prepare(`
    WITH ranked AS (
      SELECT canonical_player_id AS playerId, availability_status AS status,
             reported_status AS reportedStatus, short_comment AS shortComment,
             provider AS source, observed_at AS observedAt,
             ROW_NUMBER() OVER (PARTITION BY canonical_player_id ORDER BY observed_at DESC, id DESC) AS rn
      FROM player_injury_reports
      WHERE sport = ? AND league = ? AND season = ? AND canonical_player_id IS NOT NULL
        AND observed_at <= ? AND observed_at >= ?
    )
    SELECT playerId, status, reportedStatus, shortComment, source, observedAt
    FROM ranked WHERE rn = 1
  `).all(sport, league, season, cutoff, minObserved);
  for (const row of reports) {
    const status = String(row.status || '').trim().toLowerCase();
    if (!status) continue;
    reportByPlayer.set(row.playerId, {
      status,
      reportedStatus: row.reportedStatus || row.status,
      shortComment: row.shortComment || null,
      source: row.source || 'injury-report',
      observedAt: row.observedAt,
    });
  }

  const evidenceByGamePlayer = new Map();
  const ids = [...new Set(gameIds.filter(Boolean))];
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(', ');
    const rows = db.prepare(`
      WITH ranked AS (
        SELECT game_id AS gameId, player_id AS playerId, status, source, observed_at AS observedAt,
               ROW_NUMBER() OVER (PARTITION BY game_id, player_id ORDER BY observed_at DESC, id DESC) AS rn
        FROM player_availability_evidence
        WHERE game_id IN (${placeholders}) AND player_id IS NOT NULL
          AND observed_at <= ? AND observed_at >= ?
      )
      SELECT gameId, playerId, status, source, observedAt FROM ranked WHERE rn = 1
    `).all(...ids, cutoff, minObserved);
    for (const row of rows) {
      const status = String(row.status || '').trim().toLowerCase();
      if (!status || status === 'unknown') continue;
      evidenceByGamePlayer.set(`${row.gameId}:${row.playerId}`, {
        status,
        reportedStatus: status,
        source: row.source || 'availability-evidence',
        observedAt: row.observedAt,
      });
    }
  }

  return (gameId, playerId) => {
    const report = reportByPlayer.get(playerId) || null;
    const evidence = gameId ? evidenceByGamePlayer.get(`${gameId}:${playerId}`) || null : null;
    if (evidence && (!report || Date.parse(evidence.observedAt) > Date.parse(report.observedAt))) {
      return {...evidence, shortComment: report?.shortComment || null};
    }
    return report;
  };
}

// The 3PM specialist can adopt this resolver incrementally without changing
// its public module contract.
const loadGameInjuryResolver = loadSpecialistAvailabilityResolver;

module.exports = {loadGameInjuryResolver, loadSpecialistAvailabilityResolver};
