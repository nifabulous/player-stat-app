'use strict';

const {putAvailabilityEvidence} = require('./prediction-queries');

const {round, clamp} = require('./prediction-core');
const AVAILABILITY_FRESHNESS_HOURS = 36;

function availabilityFreshness(observedAt, cutoffAt, maxAgeHours = AVAILABILITY_FRESHNESS_HOURS) {
  const observed = Date.parse(observedAt || '');
  const cutoff = Date.parse(cutoffAt || '');
  if (!Number.isFinite(observed) || !Number.isFinite(cutoff)) {
    return {freshnessHours: null, freshnessScore: null, isFresh: false};
  }
  const freshnessHours = Math.max(0, (cutoff - observed) / 3_600_000);
  const freshnessScore = round(clamp(1 - freshnessHours / maxAgeHours, 0, 1), 4);
  return {freshnessHours: round(freshnessHours, 2), freshnessScore, isFresh: freshnessScore > 0};
}

// Only a real row for this team in the latest pre-cutoff ESPN batch establishes coverage.
// A synthetic clearance is neither team coverage nor a confirmed return to play.
function espnUnlisted(db, {season, playerId, teamId, cutoffAt, history}) {
  const recent = history?.slice(0, 3) || [];
  const age = Date.parse(cutoffAt) - Date.parse(recent[0]?.scheduledAt);
  if (!season || recent.length !== 3 || !(age > 0 && age <= 7 * 86400000)
      || !recent.every(line => line.played === 1 && line.minutes > 0 && line.availabilityStatus !== 'did-not-play')) return null;
  const summary = db.prepare(`SELECT
      MAX(observed_at) AS observedAt,
      MAX(CASE WHEN canonical_team_id = ? AND COALESCE(json_extract(payload_json,'$.cleared'),0)=0 THEN source_url END) AS sourceUrl,
      MAX(CASE WHEN canonical_team_id = ? AND COALESCE(json_extract(payload_json,'$.cleared'),0)=0 THEN 1 ELSE 0 END) AS hasTeamRow,
      MAX(CASE WHEN COALESCE(json_extract(payload_json,'$.cleared'),0)=0
        AND (canonical_player_id = ? OR (canonical_team_id = ? AND canonical_player_id IS NULL)) THEN 1 ELSE 0 END) AS hasBlockerRow
    FROM player_injury_reports WHERE sport='basketball' AND league='NBA' AND season=? AND provider='espn-injuries'
    AND observed_at=(SELECT MAX(observed_at) FROM player_injury_reports WHERE sport='basketball' AND league='NBA'
      AND season=? AND provider='espn-injuries' AND observed_at<=?)`).get(teamId, teamId, playerId, teamId, season, season, cutoffAt);
  if (!summary?.hasTeamRow || summary.hasBlockerRow || !(Date.parse(summary.observedAt) <= Date.parse(cutoffAt))
      || !availabilityFreshness(summary.observedAt, cutoffAt).isFresh) return null;
  return {status: 'unknown', assessment: 'not_listed', source: 'espn-injuries', observedAt: summary.observedAt,
    sourceUrl: summary.sourceUrl, starterStatus: 'unknown', recentGamesPlayed: recent.length, confidence: null};
}

function latestAvailability(db, {gameId, playerId, cutoffAt, teamId, league, participation, season, history}) {
  const rows = league === 'NBA'
    ? db.prepare(`SELECT payload_json AS payload, status, expected_role AS expectedRole, starter_status AS starterStatus,
          source, source_url AS sourceUrl, observed_at AS observedAt, confidence
        FROM (
          SELECT payload_json, status, expected_role, starter_status, source, source_url, observed_at, confidence,
            ROW_NUMBER() OVER (PARTITION BY source ORDER BY observed_at DESC, id DESC) AS rn
          FROM player_availability_evidence
          WHERE game_id = ? AND player_id = ? AND observed_at <= ? AND julianday(observed_at) <= julianday(?)
        )
        WHERE rn = 1
        ORDER BY observed_at DESC`).all(gameId, playerId, cutoffAt, cutoffAt)
    : db.prepare(`SELECT payload_json AS payload, status, expected_role AS expectedRole, starter_status AS starterStatus,
          source, source_url AS sourceUrl, observed_at AS observedAt, confidence
        FROM player_availability_evidence
        WHERE game_id = ? AND player_id = ? AND observed_at <= ? AND julianday(observed_at) <= julianday(?)
        ORDER BY observed_at DESC, id DESC
        LIMIT 1`).all(gameId, playerId, cutoffAt, cutoffAt);
  let row = league === 'NBA' ? nbaAvailability(rows, teamId, participation, at => availabilityFreshness(at, cutoffAt)) : rows[0];
  if (league === 'NBA' && (!row || row.assessment === 'awaiting_report') && row?.source !== 'nba-team-report'
      && !['out','questionable'].includes(row?.status) && !participation?.zeroHeavy) {
    row = espnUnlisted(db, {season, playerId, teamId, cutoffAt, history}) || row;
  }
  if (row) delete row.payload;
  if (!row?.observedAt) {
    return {
      ...row, status: 'unknown', effectiveStatus: 'unknown', expectedRole: null, starterStatus: 'unknown',
      source: null, sourceUrl: null, observedAt: null, confidence: null,
      freshnessHours: null, freshnessScore: null, isFresh: false,
    };
  }
  const freshness = availabilityFreshness(row.observedAt, cutoffAt);
  return {
    ...row,
    effectiveStatus: !freshness.isFresh || ['needs_review', 'awaiting_report'].includes(row.assessment) ? 'unknown' : row.status,
    ...freshness,
  };
}

// Trusted, manually reconciled NBA report. Never infer completeness from a provider's omissions.
// roster: [{playerId, active}], entries: [{playerId, status}]. IDs are canonical.
function importTeamReport(db, report) {
  const {gameId, teamId, roster, entries, sourceUrl, complete, reportedCount} = report;
  if (typeof report.observedAt !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(report.observedAt.trim())) {
    throw new Error('Invalid NBA report observedAt: explicit timezone required');
  }
  const observedAt = new Date(report.observedAt).toISOString();
  const game = db.prepare("SELECT scheduled_at FROM games WHERE id=? AND league='NBA' AND ? IN (home_team_id,away_team_id)").get(gameId, teamId);
  if (!game || !report.observedAt || Date.parse(observedAt) >= Date.parse(game.scheduled_at)
      || !/^https:\/\/(?:[\w-]+\.)*nba\.com\//i.test(sourceUrl) || typeof complete !== 'boolean'
      || !Array.isArray(roster) || !roster.length || !Array.isArray(entries) || reportedCount !== entries.length) {
    throw new Error('Invalid NBA report, roster or entry count');
  }
  const ids = new Set(roster.map(row => row.playerId));
  const listed = new Map(entries.map(row => [row.playerId, row.status]));
  if (ids.size !== roster.length || listed.size !== entries.length
      || roster.some(row => !row.playerId || typeof row.active !== 'boolean')
      || entries.some(row => !ids.has(row.playerId) || !['available','questionable','out','unknown'].includes(row.status))) {
    throw new Error('Duplicate or unresolved NBA roster or injury entry');
  }
  db.exec('SAVEPOINT nba_report');
  try {
    for (const {playerId, active} of roster) {
      putAvailabilityEvidence(db, {gameId, playerId, observedAt, sourceUrl, source: 'nba-team-report',
        status: active ? listed.get(playerId) || 'unknown' : 'out',
        payload: {teamId, complete, active, listed: listed.has(playerId), reportedCount}});
    }
    db.exec('RELEASE nba_report');
    return roster.length;
  } catch (error) {
    db.exec('ROLLBACK TO nba_report; RELEASE nba_report');
    throw error;
  }
}

function nbaAvailability(rows, teamId, participation, freshness) {
  const fresh = rows.filter(row => freshness(row.observedAt).isFresh);
  const report = fresh.find(row => row.source === 'nba-team-report');
  const latest = fresh.filter((row, index) => fresh.findIndex(item => item.source === row.source) === index);
  const directRows = latest.filter(row => row.source !== 'nba-team-report');
  const direct = directRows.find(row => row.starterStatus === 'confirmed') || directRows[0];
  const metadata = report && JSON.parse(report.payload);
  const confirmed = direct?.starterStatus === 'confirmed';
  const risk = latest.find(row => row.status === 'out') || latest.find(row => row.status === 'questionable');
  const newerReport = report && risk && Date.parse(report.observedAt) > Date.parse(risk.observedAt)
    && (report.status === 'available' || (metadata?.complete === true && metadata.active === true && metadata.listed === false && metadata.teamId === teamId));
  const newerConfirmed = confirmed && risk && Date.parse(direct.observedAt) > Date.parse(risk.observedAt);
  if (risk && !newerReport && !newerConfirmed) return {...risk, assessment: risk.status};
  const cleared = direct?.source === 'espn-injuries' && JSON.parse(direct.payload).cleared;
  if (confirmed || (direct?.status === 'available' && !cleared && !risk)) {
    return {...direct, status: 'available', assessment: 'available'};
  }
  if (report?.status === 'available') return {...report, assessment: 'available'};
  if (metadata?.complete === true && metadata.active === true && metadata.listed === false
      && metadata.teamId === teamId && (!direct || (cleared && directRows.length === 1)) && participation?.sampleSize > participation?.nonPlayed
      && !participation.zeroHeavy) {
    return {...report, assessment: 'presumed_available', participation};
  }
  const assessment = metadata?.complete || (direct && !cleared) ? 'needs_review' : 'awaiting_report';
  return {...(report || direct || rows[0]), ...(cleared ? {status: 'unknown'} : {}), assessment};
}

module.exports = {importTeamReport, latestAvailability, AVAILABILITY_FRESHNESS_HOURS};

if (require.main === module) {
  const db = require('./db').openDb(process.argv[2]);
  try {
    console.log(importTeamReport(db, JSON.parse(require('node:fs').readFileSync(process.argv[3], 'utf8'))));
  } finally { db.close(); }
}
