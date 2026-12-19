#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentEvidence, recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

function parseJson(value, fallback = {}) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function number(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function timestamp(value, field) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error(`${field} must be a valid timestamp`);
  return result.toISOString();
}

function hours(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result <= 0 || result > MAX_HORIZON_HOURS) throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  return result;
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function standardDeviation(values) {
  if (values.length < 2) return values.length ? 0 : null;
  const average = mean(values);
  return Math.sqrt(values.reduce((sum, value) => sum + ((value - average) ** 2), 0) / values.length);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function round(value, digits = 2) {
  return value === null || value === undefined ? null : Math.round(value * (10 ** digits)) / (10 ** digits);
}

function upcomingForecasts(db, {season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  const asOf = timestamp(now, 'now');
  const end = new Date(Date.parse(asOf) + hours(horizonHours) * 60 * 60 * 1000).toISOString();
  const clauses = [
    "g.sport = 'basketball'", "g.league = 'NBA'", 'g.season = ?', "g.status = 'scheduled'",
    'g.scheduled_at >= ?', 'g.scheduled_at < ?', 'g.updated_at <= ?', 'pp.generated_at <= ?', 'pp.cutoff_at <= ?',
  ];
  const args = [season, asOf, end, asOf, asOf, asOf];
  if (gameId) { clauses.push('g.id = ?'); args.push(gameId); }
  return db.prepare(`WITH ranked AS (
      SELECT pp.id AS predictionId, pp.game_id AS gameId, pp.player_id AS playerId, pp.minutes_json AS minutesJson,
        pp.feature_snapshot_json AS snapshotJson, pp.generated_at AS generatedAt, pp.cutoff_at AS cutoffAt,
        g.scheduled_at AS scheduledAt, COALESCE(p.preferred_name, p.display_name) AS playerName,
        ROW_NUMBER() OVER (PARTITION BY pp.game_id, pp.player_id ORDER BY pp.generated_at DESC, pp.id DESC) AS forecastRank
      FROM player_predictions pp
      JOIN prediction_runs pr ON pr.id = pp.run_id AND pr.sport = 'basketball' AND pr.season = ?
      JOIN games g ON g.id = pp.game_id
      JOIN canonical_players p ON p.id = pp.player_id
      WHERE ${clauses.join(' AND ')}
    ) SELECT predictionId, gameId, playerId, playerName, scheduledAt, minutesJson, snapshotJson, generatedAt, cutoffAt
      FROM ranked WHERE forecastRank = 1 ORDER BY scheduledAt ASC, playerName ASC, playerId ASC`).all(season, ...args)
    .map(row => ({...row, minutes: parseJson(row.minutesJson, {}), snapshot: parseJson(row.snapshotJson, {})}));
}

function history(db, {playerId, season, before, asOf, teamId = null}) {
  const clauses = ['l.player_id = ?', 'g.sport = \'basketball\'', 'g.league = \'NBA\'', 'g.season = ?', "g.status = 'final'", 'g.scheduled_at < ?', 'g.scheduled_at <= ?', 'g.updated_at <= ?', 'l.updated_at <= ?'];
  const args = [playerId, season, before, asOf, asOf, asOf];
  if (teamId) { clauses.push('l.team_id = ?'); args.push(teamId); }
  return db.prepare(`SELECT l.game_id AS gameId, l.minutes, l.started, l.updated_at AS updatedAt
    FROM player_game_lines l JOIN games g ON g.id = l.game_id
    WHERE ${clauses.join(' AND ')} ORDER BY g.scheduled_at DESC, l.updated_at DESC, l.game_id DESC LIMIT 10`).all(...args);
}

function availability(db, {gameId, playerId, asOf}) {
  return db.prepare(`SELECT id, status, expected_role AS expectedRole, starter_status AS starterStatus,
      source, source_url AS sourceUrl, observed_at AS observedAt, confidence, payload_json AS payloadJson
    FROM player_availability_evidence WHERE game_id = ? AND player_id = ? AND observed_at <= ?
    ORDER BY observed_at DESC, id DESC LIMIT 1`).get(gameId, playerId, asOf) || null;
}

function assess(row, lines, availabilityRow) {
  const minutes = lines.map(line => number(line.minutes)).filter(value => value !== null);
  const average = mean(minutes);
  const volatility = standardDeviation(minutes);
  const starterLines = lines.filter(line => line.started === 0 || line.started === 1);
  const starterRate = starterLines.length ? starterLines.filter(line => line.started === 1).length / starterLines.length : null;
  const starterMinutes = starterLines.filter(line => line.started === 1).map(l => number(l.minutes)).filter(v => v !== null);
  const benchMinutes = starterLines.filter(line => line.started === 0).map(l => number(l.minutes)).filter(v => v !== null);
  const starterMean = mean(starterMinutes);
  const benchMean = mean(benchMinutes);
  const baseline = number(row.minutes.estimate) ?? average;
  const status = availabilityRow?.status || 'unknown';
  const forecastAvailability = row.snapshot?.availability?.status || null;
  const forecastPlayProbability = number(row.snapshot?.playProbability);
  const forecastSemantics = row.snapshot?.minutesSemantics || null;
  const validForecastProbability = forecastPlayProbability !== null && forecastPlayProbability >= 0 && forecastPlayProbability <= 1;
  const usesForecastProbability = status === 'questionable' && forecastSemantics === 'conditional-on-playing'
    && forecastAvailability === 'questionable' && validForecastProbability;
  const hasVerifiedMixture = status === 'questionable' && usesForecastProbability;
  const playProbability = status === 'out' ? 0 : hasVerifiedMixture ? forecastPlayProbability
    : status === 'questionable' ? null : status === 'available' ? 1 : null;
  const applyMixture = status === 'out' || hasVerifiedMixture;

  const starterStatus = availabilityRow?.starterStatus || 'unknown';
  let roleMinutes = 0;
  let blowoutMinutes = 0;
  let backToBackMinutes = 0;
  let spreadBoost = 0;
  const findings = [];
  const evidenceSourceIds = [];
  const availabilitySourceId = availabilityRow?.observedAt
    ? `availability-${row.gameId}-${row.playerId}-${availabilityRow.observedAt}`
    : null;
  const registerAvailabilityEvidence = () => {
    if (availabilitySourceId && !evidenceSourceIds.includes(availabilitySourceId)) {
      evidenceSourceIds.push(availabilitySourceId);
    }
  };

  if (baseline !== null && status !== 'out') {
    if (starterStatus === 'confirmed' && starterRate !== null && starterRate < 0.5) {
      const target = starterMean !== null && starterMean > baseline ? starterMean - baseline : 2.5;
      roleMinutes = round(Math.max(0, Math.min(3, target)));
      if (roleMinutes > 0) {
        registerAvailabilityEvidence();
        findings.push({
          findingType: 'ROLE_PROMOTION_STARTER', severity: 'medium',
          summary: `${row.playerName} is confirmed starter despite ${(starterRate * 100).toFixed(0)}% recent start rate; challenger minutes raised +${roleMinutes}`,
          recommendation: 'review_starter_upside', evidenceSourceIds: availabilitySourceId ? [availabilitySourceId] : [],
        });
      }
    } else if (starterStatus === 'not_expected' && starterRate !== null && starterRate >= 0.7) {
      const target = benchMean !== null && benchMean < baseline ? benchMean - baseline : -3.5;
      roleMinutes = round(Math.min(0, Math.max(-4, target)));
      if (roleMinutes < 0) {
        registerAvailabilityEvidence();
        findings.push({
          findingType: 'ROLE_DEMOTION_BENCH', severity: 'medium',
          summary: `${row.playerName} is not expected to start despite ${(starterRate * 100).toFixed(0)}% recent start rate; challenger minutes lowered ${roleMinutes}`,
          recommendation: 'review_bench_downside', evidenceSourceIds: availabilitySourceId ? [availabilitySourceId] : [],
        });
      }
    }
    if (row.snapshot?.blowoutRisk === 'elevated' && baseline >= 26) {
      blowoutMinutes = -1.5;
      spreadBoost += 1.0;
      findings.push({
        findingType: 'BLOWOUT_MINUTES_RISK', severity: 'low',
        summary: `${row.playerName} faces elevated blowout risk; challenger minutes trimmed -1.5 and range widened`,
        recommendation: 'widen_minutes_range', evidenceSourceIds: [],
      });
    }
    if (row.snapshot?.schedule?.backToBack === true && baseline >= 26) {
      backToBackMinutes = -1.0;
      findings.push({
        findingType: 'BACK_TO_BACK_FATIGUE', severity: 'low',
        summary: `${row.playerName} is on a back-to-back; challenger minutes trimmed -1.0`,
        recommendation: 'account_for_b2b_fatigue', evidenceSourceIds: [],
      });
    }
  }

  const adjustedBaseline = baseline === null ? null : Math.max(0, Math.min(48, baseline + roleMinutes + blowoutMinutes + backToBackMinutes));
  const revised = adjustedBaseline === null ? null : Math.max(0, Math.min(48,
    playProbability === null || (status === 'questionable' && !applyMixture) ? adjustedBaseline : adjustedBaseline * playProbability));
  const spread = Math.max(2, volatility ?? 2) + spreadBoost;
  if (availabilityRow && ['out', 'questionable'].includes(status)) {
    registerAvailabilityEvidence();
    findings.push({
      findingType: status === 'out' ? 'MINUTES_RESTRICTION_OUT' : 'MINUTES_RESTRICTION_QUESTIONABLE',
      severity: status === 'out' ? 'high' : 'medium',
      summary: `${row.playerName} has ${status} availability evidence; expected minutes are adjusted`,
      recommendation: status === 'out' ? 'exclude_player' : 'review_minutes', evidenceSourceIds,
    });
  }
  if (volatility !== null && volatility >= 6) findings.push({
    findingType: 'ROTATION_INSTABILITY', severity: 'low',
    summary: `${row.playerName} has volatile recent minutes`, recommendation: 'widen_minutes_range', evidenceSourceIds: [],
  });
  if (baseline === null || !minutes.length) findings.push({
    findingType: 'NO_MINUTES_HISTORY', severity: 'low',
    summary: `${row.playerName} has insufficient recent minutes history`, recommendation: 'keep_baseline_unknown', evidenceSourceIds: [],
  });
  return {
    predictionId: row.predictionId, gameId: row.gameId, playerId: row.playerId, playerName: row.playerName,
    baselineMinutes: round(baseline), revisedMinutes: round(revised),
    adjustments: {roleMinutes, blowoutMinutes, backToBackMinutes},
    lowerMinutes: revised === null ? null : round(status === 'questionable' && applyMixture ? 0 : Math.max(0, revised - 1.25 * spread)),
    upperMinutes: revised === null ? null : round(Math.min(48, status === 'out' ? 0 : status === 'questionable' && applyMixture ? adjustedBaseline + 1.25 * spread : revised + 1.25 * spread)),
    conditionalMinutes: round(adjustedBaseline), playProbability,
    minutesBasis: status === 'questionable'
      ? (usesForecastProbability ? 'forecast-participation-mixture' : 'unverified-forecast-semantics')
      : status === 'unknown' ? 'unknown-availability' : 'conditional-on-availability',
    historicalMean: round(average),
    historicalMedian: round(median(minutes)), historicalVolatility: round(volatility), rotationStability: volatility === null ? null : round(Math.max(0, 1 - volatility / 12), 4),
    starterRate: round(starterRate, 4), gamesRead: minutes.length, availability: availabilityRow ? {
      id: availabilityRow.id, status: availabilityRow.status, source: availabilityRow.source, sourceUrl: availabilityRow.sourceUrl || null, observedAt: availabilityRow.observedAt,
      confidence: number(availabilityRow.confidence), expectedRole: availabilityRow.expectedRole, starterStatus: availabilityRow.starterStatus,
    } : {status: 'unknown', source: null, observedAt: null, confidence: null, expectedRole: null, starterStatus: 'unknown'},
    findings,
    history: lines.map(line => ({gameId: line.gameId, minutes: number(line.minutes), started: line.started, updatedAt: line.updatedAt})),
  };
}

function runPlayingMinutesAgent(db, {sport = 'basketball', competition = 'global', season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('playing minutes agent currently supports basketball only');
  assertGlobalCompetition(competition, 'playing minutes agent');
  const asOf = timestamp(now, 'now');
  const forecasts = upcomingForecasts(db, {season, gameId, now: asOf, horizonHours});
  const assessments = forecasts.map(row => assess(row, history(db, {playerId: row.playerId, season, before: row.scheduledAt, asOf, teamId: row.snapshot.teamId || null}), availability(db, {gameId: row.gameId, playerId: row.playerId, asOf})));
  const inputRevision = crypto.createHash('sha256').update(JSON.stringify(assessments)).digest('hex');
  return runAgent(db, {
    agentName: 'playing-minutes', agentVersion: '1', sport, competition, season,
    scope: {competition, gameId, horizonHours: hours(horizonHours), asOf, inputRevision}, now,
    execute: ({id}) => {
      const evidence = assessments.flatMap(item => {
        const historyEvidence = item.history.map(entry => ({
          id: `minutes-history-${item.playerId}-${entry.gameId}`, gameId: item.gameId, playerId: item.playerId,
          sourceType: 'minutes-history', sourceRecordId: entry.gameId, observedAt: entry.updatedAt,
          payload: {minutes: entry.minutes, started: entry.started},
        }));
        const availabilityEvidence = item.availability.observedAt ? [{
          id: `availability-${item.gameId}-${item.availability.id}`,
          gameId: item.gameId, playerId: item.playerId, sourceType: item.availability.source || 'availability',
          sourceUrl: item.availability.sourceUrl || null, sourceRecordId: `availability-${item.gameId}-${item.playerId}-${item.availability.observedAt}`,
          observedAt: item.availability.observedAt, payload: item.availability,
        }] : [];
        return [...historyEvidence, ...availabilityEvidence];
      });
      const storedEvidence = recordAgentEvidence(db, {agentRunId: id, evidence, now: asOf});
      const idsByKey = new Map(evidence.map((item, index) => [item.sourceRecordId || item.id, storedEvidence.ids[index]]));
      const findings = assessments.flatMap(item => item.findings.map(finding => ({
        findingType: finding.findingType, severity: finding.severity, gameId: item.gameId, playerId: item.playerId,
        summary: finding.summary, recommendation: finding.recommendation,
        evidenceIds: finding.evidenceSourceIds.map(sourceId => idsByKey.get(sourceId)).filter(Boolean),
      })));
      const storedFindings = recordAgentFindings(db, {agentRunId: id, findings, now: asOf});
      return {status: assessments.length ? 'completed' : 'skipped', asOf, horizonHours: hours(horizonHours), analyzed: assessments.length,
        evidence: storedEvidence.inserted, findings: storedFindings.inserted, assessments};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--game-id') args.gameId = argv[++index];
    else if (argv[index] === '--hours') args.horizonHours = Number(argv[++index]);
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runPlayingMinutesAgent(db, {season, gameId: args.gameId || null, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Playing minutes agent failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {assess, history, main, runPlayingMinutesAgent, upcomingForecasts};
