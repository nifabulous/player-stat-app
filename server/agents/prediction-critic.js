#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {recordAgentDecisions} = require('./decisions');
const {runAgent} = require('./runner');
const {pendingSelections, diagnosePendingSelections} = require('./prediction-analyst');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;
const MAX_HORIZON_HOURS = 72;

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

function horizon(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result < 1 || result > MAX_HORIZON_HOURS) throw new Error(`hours must be between 1 and ${MAX_HORIZON_HOURS}`);
  return result;
}

function marketValue(recent, market) {
  return recent.map(row => number(row[market])).filter(value => value !== null);
}

function critique(row, asOf) {
  const quoteTimestamp = row.quoteCapturedAt ? Date.parse(row.quoteCapturedAt) : NaN;
  const quoteIsInvalidOrFuture = !Number.isFinite(quoteTimestamp) || quoteTimestamp > Date.parse(asOf);
  if (quoteIsInvalidOrFuture) return {
    selectionId: row.selectionId, gameId: row.gameId, playerId: row.playerId, playerName: row.playerName, decision: 'wait',
    reasonCodes: [Number.isFinite(quoteTimestamp) ? 'POST_CUTOFF_QUOTE' : 'MISSING_QUOTE_TIME'],
    supportingEvidence: [], opposingEvidence: [Number.isFinite(quoteTimestamp) ? 'POST_CUTOFF_QUOTE' : 'MISSING_QUOTE_TIME'],
    sensitivity: {sampleSize: null, hitRate: null, nearMisses: null},
  };
  const recent = Array.isArray(row.featureSnapshot.recent) ? row.featureSnapshot.recent : [];
  const values = marketValue(recent, row.market);
  const line = number(row.line);
  const probability = number(row.modelProbability);
  const edge = number(row.edge);
  const expectedValue = number(row.expectedValue);
  const reasons = [];
  const supporting = [];
  const opposing = [];
  if (expectedValue === null) { reasons.push('MISSING_EXPECTED_VALUE'); opposing.push('MISSING_EXPECTED_VALUE'); }
  else if (expectedValue <= 0) { reasons.push('NON_POSITIVE_EXPECTED_VALUE'); opposing.push('NON_POSITIVE_EXPECTED_VALUE'); }
  else supporting.push('POSITIVE_EXPECTED_VALUE');
  const outcomes = line === null ? [] : values.map(value => value === line ? 'push' : (row.side === 'over' ? value > line : value < line) ? 'win' : 'loss');
  const settledOutcomes = outcomes.filter(outcome => outcome !== 'push');
  const hitRate = settledOutcomes.length ? settledOutcomes.filter(outcome => outcome === 'win').length / settledOutcomes.length : null;
  const nearMisses = line === null ? 0 : values.filter(value => Math.abs(value - line) <= 1).length;
  if (values.length < 6) { reasons.push('SMALL_HISTORICAL_SAMPLE'); opposing.push('SMALL_HISTORICAL_SAMPLE'); }
  if (nearMisses >= 2 && nearMisses >= values.length * 0.4) { reasons.push('FRAGILE_HIT_MARGIN'); opposing.push('FRAGILE_HIT_MARGIN'); }
  if (hitRate !== null && hitRate >= 0.7) supporting.push('RECENT_HIT_RATE_SUPPORT');
  if (hitRate !== null && hitRate < 0.5) { reasons.push('RECENT_HIT_RATE_WEAK'); opposing.push('RECENT_HIT_RATE_WEAK'); }
  if (hitRate !== null && hitRate >= 0.5 && hitRate < 0.7) { reasons.push('NEUTRAL_HIT_RATE'); opposing.push('NEUTRAL_HIT_RATE'); }
  const rawAvailability = row.featureSnapshot.availability || {};
  const observedAt = rawAvailability.observedAt ? Date.parse(rawAvailability.observedAt) : NaN;
  const ageHours = Number.isFinite(observedAt) ? (Date.parse(asOf) - observedAt) / 3600000 : Infinity;
  const availabilityFresh = Number.isFinite(observedAt) && observedAt <= Date.parse(asOf) && ageHours <= 36;
  const assessment = rawAvailability.assessment;
  const presumed = assessment === 'presumed_available' && rawAvailability.source === 'nba-team-report'
    && rawAvailability.status === 'unknown' && availabilityFresh && ageHours < 36;
  const unlisted = assessment === 'not_listed' && rawAvailability.source === 'espn-injuries'
    && rawAvailability.status === 'unknown' && rawAvailability.recentGamesPlayed === 3 && availabilityFresh && ageHours < 36;
  const pending = ['awaiting_report', 'needs_review'].includes(assessment);
  const status = presumed ? 'available' : availabilityFresh && !pending ? (rawAvailability.status || 'unknown') : 'unknown';
  if (presumed) supporting.push('PRESUMED_AVAILABLE');
  if (pending) {
    const reason = assessment === 'awaiting_report' ? 'AWAITING_TEAM_REPORT' : 'AVAILABILITY_UNCONFIRMED';
    reasons.push(reason);
    opposing.push(reason);
  }
  if (!availabilityFresh && !pending) { reasons.push('STALE_OR_MISSING_AVAILABILITY'); opposing.push('STALE_OR_MISSING_AVAILABILITY'); }
  if (line === null) { reasons.push('MISSING_MARKET_LINE'); opposing.push('MISSING_MARKET_LINE'); }
  if (status === 'out') { reasons.push('PLAYER_OUT'); opposing.push('PLAYER_OUT'); }
  else if (!pending && !unlisted && status !== 'available') { reasons.push(status === 'unknown' ? 'MISSING_AVAILABILITY' : 'AVAILABILITY_UNCONFIRMED'); opposing.push(status === 'unknown' ? 'MISSING_AVAILABILITY' : 'AVAILABILITY_UNCONFIRMED'); }
  let decision = 'uncertain';
  if (status === 'out') decision = 'unsupported';
  else if (reasons.includes('POST_CUTOFF_QUOTE')) decision = 'wait';
  else if (status === 'available' && line !== null && settledOutcomes.length > 0 && probability !== null && edge !== null && expectedValue !== null && expectedValue > 0 && probability >= 0.65 && edge > 0.05 && !reasons.includes('RECENT_HIT_RATE_WEAK')) decision = reasons.length ? 'uncertain' : 'supported';
  else if (reasons.includes('RECENT_HIT_RATE_WEAK')) decision = settledOutcomes.length >= 6 ? 'unsupported' : 'uncertain';
  return {
    selectionId: row.selectionId, gameId: row.gameId, playerId: row.playerId, playerName: row.playerName, decision,
    reasonCodes: [...new Set(reasons)], supportingEvidence: [...new Set(supporting)], opposingEvidence: [...new Set(opposing)],
    sensitivity: {sampleSize: values.length, hitRate: hitRate === null ? null : Math.round(hitRate * 1000) / 1000, nearMisses},
  };
}

function runPredictionCritic(db, {sport = 'basketball', competition = 'global', season = '2026/27', gameId = null, now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('prediction critic currently supports basketball only');
  assertGlobalCompetition(competition, 'prediction critic');
  const asOf = timestamp(now, 'now');
  const rows = pendingSelections(db, {season, gameId, now: asOf, horizonHours});
  const critiques = rows.map(row => critique(row, asOf));
  const skipDiag = critiques.length ? null : diagnosePendingSelections(db, {season, gameId, now: asOf, horizonHours});
  const inputRevision = crypto.createHash('sha256').update(JSON.stringify({critiques, skipDiag})).digest('hex');
  return runAgent(db, {
    agentName: 'prediction-critic', agentVersion: '1', sport, competition, season,
    scope: {competition, gameId, horizonHours: horizon(horizonHours), asOf, inputRevision}, now,
    execute: ({id}) => {
      const stored = recordAgentDecisions(db, {agentRunId: id, decisions: critiques.map(item => ({
        selectionId: item.selectionId, decision: item.decision, reasonCodes: item.reasonCodes,
        supportingEvidence: item.supportingEvidence, opposingEvidence: item.opposingEvidence,
      })), now: asOf, decisionVersion: 'critic-1'});
      return {status: critiques.length ? 'completed' : 'skipped', asOf, horizonHours: horizon(horizonHours), analyzed: critiques.length,
        decisions: stored.inserted, critiques, ...(skipDiag || {})};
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
    const result = runPredictionCritic(db, {season, gameId: args.gameId || null, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Prediction critic failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {critique, main, runPredictionCritic};
