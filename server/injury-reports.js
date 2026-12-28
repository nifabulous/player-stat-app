'use strict';

const {resolveTeam, resolvePlayer} = require('./identity');
const {putAvailabilityEvidence} = require('./predictions');
const {createAvailabilityPruner} = require('./availability-repeats');
const {compactPayloadObject} = require('./payload-compact');

function runTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function importEspnInjuryReport(db, report, {season = report.season, now = new Date().toISOString(), provider = 'espn-schedule', idFactory} = {}) {
  if (!report || !Array.isArray(report.injuries)) throw new Error('injury report must contain injuries');
  return runTransaction(db, () => {
    let rows = 0;
    let availabilityEvidence = 0;
    let newPlayers = 0;
    const insert = db.prepare(`INSERT INTO player_injury_reports
      (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
       player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
      VALUES ('basketball', 'NBA', ?, 'espn-injuries', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, provider_injury_id, observed_at) DO UPDATE SET provider_player_id = excluded.provider_player_id,
        provider_team_id = excluded.provider_team_id, canonical_player_id = excluded.canonical_player_id,
        canonical_team_id = excluded.canonical_team_id, player_name = excluded.player_name, team_name = excluded.team_name,
        reported_status = excluded.reported_status, availability_status = excluded.availability_status, injury_date = excluded.injury_date,
        short_comment = excluded.short_comment, long_comment = excluded.long_comment, detail = excluded.detail, return_date = excluded.return_date,
        source_url = excluded.source_url, payload_json = excluded.payload_json`);
    const incomingIds = new Set(report.injuries.map(injury => String(injury.providerInjuryId || '')).filter(Boolean));
    // ESPN can relist a player under a new injury id. Still listed means still injured, so clearing
    // is decided per player, not per injury id.
    const incomingPlayers = new Set(report.injuries.map(injury => String(injury.providerPlayerId || '')).filter(Boolean));
    const observedAt = report.observedAt || now;
    const pruneRepeat = createAvailabilityPruner(db);
    // ESPN publishes a snapshot, not a delta.  A player who was present in the
    // previous active snapshot but is absent now is available/unknown until a
    // newer report says otherwise.  Preserve the old row for audit history and
    // append an explicit clearing row instead of leaving a stale OUT forever.
    const previousActive = db.prepare(`SELECT provider_injury_id AS providerInjuryId, provider_player_id AS providerPlayerId,
        provider_team_id AS providerTeamId, canonical_player_id AS canonicalPlayerId, canonical_team_id AS canonicalTeamId,
        player_name AS playerName, team_name AS teamName, source_url AS sourceUrl
      FROM player_injury_reports
      WHERE provider = 'espn-injuries' AND season = ? AND availability_status IN ('out', 'questionable', 'unknown') AND COALESCE(json_extract(payload_json,'$.cleared'),0)=0
        AND julianday(observed_at) < julianday(?)
        AND observed_at = (SELECT MAX(observed_at) FROM player_injury_reports WHERE provider = 'espn-injuries' AND season = ? AND julianday(observed_at) < julianday(?))`)
      .all(season, observedAt, season, observedAt);
    const clear = db.prepare(`INSERT INTO player_injury_reports
      (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
       player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
      VALUES ('basketball', 'NBA', ?, 'espn-injuries', ?, ?, ?, ?, ?, ?, ?, 'unknown', 'unknown', NULL, 'No longer listed in ESPN snapshot', NULL, NULL, NULL, ?, ?, ?)
      ON CONFLICT(provider, provider_injury_id, observed_at) DO NOTHING`);
    for (const prior of previousActive) {
      if (incomingIds.has(String(prior.providerInjuryId)) || incomingPlayers.has(String(prior.providerPlayerId || ''))) continue;
      const clearId = `${prior.providerInjuryId}:clear:${observedAt}`;
      clear.run(season, clearId, prior.providerPlayerId, prior.providerTeamId, prior.canonicalPlayerId, prior.canonicalTeamId,
        prior.playerName, prior.teamName, prior.sourceUrl, observedAt, JSON.stringify({cleared: true, supersedes: prior.providerInjuryId}));
      if (!prior.canonicalPlayerId || !prior.canonicalTeamId) continue;
      const upcoming = db.prepare(`SELECT id FROM games
        WHERE sport = 'basketball' AND league = 'NBA' AND season = ? AND (home_team_id = ? OR away_team_id = ?)
          AND status IN ('scheduled', 'live') AND scheduled_at >= ?`).all(season, prior.canonicalTeamId, prior.canonicalTeamId, observedAt);
      for (const game of upcoming) {
        putAvailabilityEvidence(db, {gameId: game.id, playerId: prior.canonicalPlayerId, status: 'unknown', expectedRole: null,
          starterStatus: 'unknown', source: 'espn-injuries', sourceUrl: report.sourceUrl, observedAt, confidence: null,
          payload: {cleared: true, supersedes: prior.providerInjuryId}});
        availabilityEvidence++;
      }
    }
    for (const injury of report.injuries) {
      if (!injury.providerTeamId || !injury.providerTeamName) continue;
      const team = resolveTeam(db, {
        provider, providerTeamId: injury.providerTeamId, season, sport: 'basketball', league: 'NBA', name: injury.providerTeamName,
        sourceUrl: report.sourceUrl, idFactory,
      });
      const player = resolvePlayer(db, {
        provider, providerPlayerId: injury.providerPlayerId, season, providerName: injury.providerName,
        providerTeamId: injury.providerTeamId, canonicalTeamId: team.id, sourceUrl: injury.sourceUrl, idFactory, now,
      });
      if (player.created) newPlayers++;
      insert.run(season, injury.providerInjuryId, injury.providerPlayerId, injury.providerTeamId, player.id, team.id,
        injury.providerName, injury.providerTeamName, injury.reportedStatus, injury.availabilityStatus, injury.injuryDate,
        injury.shortComment, injury.longComment, injury.detail, injury.returnDate, injury.sourceUrl, observedAt, JSON.stringify(compactPayloadObject(injury.payload || {})));
      rows++;
      const upcoming = db.prepare(`SELECT id FROM games
        WHERE sport = 'basketball' AND league = 'NBA' AND season = ? AND (home_team_id = ? OR away_team_id = ?)
          AND status IN ('scheduled', 'live') AND scheduled_at >= ?`).all(season, team.id, team.id, report.observedAt || now);
      for (const game of upcoming) {
        putAvailabilityEvidence(db, {
          gameId: game.id, playerId: player.id, status: injury.availabilityStatus, expectedRole: null, starterStatus: 'unknown',
          source: 'espn-injuries', sourceUrl: report.sourceUrl, observedAt, confidence: 0.9, payload: injury.payload || {},
        });
        pruneRepeat({gameId: game.id, playerId: player.id, source: 'espn-injuries', observedAt});
        availabilityEvidence++;
      }
    }
    const cleared = previousActive.filter(prior => !incomingIds.has(String(prior.providerInjuryId)) && !incomingPlayers.has(String(prior.providerPlayerId || ''))).length;
    return {rows, availabilityEvidence, newPlayers, cleared, observedAt, sourceUrl: report.sourceUrl || null};
  });
}

function listInjuryReports(db, {season = null, limit = 200, latestOnly = true} = {}) {
  const seasonClause = season ? 'season = ?' : '1 = 1';
  const args = season ? [season] : [];
  const latestClause = latestOnly
    ? ` AND observed_at = (SELECT MAX(observed_at) FROM player_injury_reports WHERE ${seasonClause})`
    : '';
  if (latestOnly && season) args.push(season);
  args.push(limit);
  return db.prepare(`SELECT id, sport, league, season, provider, provider_injury_id AS providerInjuryId,
      provider_player_id AS providerPlayerId, canonical_player_id AS playerId, player_name AS playerName,
      canonical_team_id AS teamId, team_name AS teamName, reported_status AS reportedStatus,
      availability_status AS availabilityStatus, injury_date AS injuryDate, short_comment AS shortComment,
      long_comment AS longComment, detail, return_date AS returnDate, source_url AS sourceUrl, observed_at AS observedAt
    FROM player_injury_reports WHERE ${seasonClause}${latestClause} ORDER BY observed_at DESC, player_name ASC LIMIT ?`).all(...args)
    .map(row => ({...row, detail: plainInjuryDetail(row.detail)}));
}

// Snapshots stored before Nov 2026 joined detail parts with a middle dot. Read them back as plain commas.
function plainInjuryDetail(detail) {
  return typeof detail === 'string' ? detail.split(/\s*\u00b7\s*/).filter(Boolean).join(', ') : detail ?? null;
}

module.exports = {importEspnInjuryReport, listInjuryReports, plainInjuryDetail};
