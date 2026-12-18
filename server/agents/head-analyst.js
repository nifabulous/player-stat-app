#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {runDataIntegrityAgent} = require('./data-integrity');
const {runNBAResearchAgent} = require('./nba-research');
const {runPlayingMinutesAgent} = require('./playing-minutes');
const {runPredictionAnalyst} = require('./prediction-analyst');
const {runPredictionCritic} = require('./prediction-critic');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_HORIZON_HOURS = 24;

function timestamp(value) {
  const result = new Date(value);
  if (!Number.isFinite(result.getTime())) throw new Error('now must be a valid timestamp');
  return result.toISOString();
}

function horizon(value) {
  const result = Number(value ?? DEFAULT_HORIZON_HOURS);
  if (!Number.isFinite(result) || result < 1 || result > 72) throw new Error('hours must be between 1 and 72');
  return result;
}

function latestPredictionRevision(db, {sport = 'basketball', season = '2026/27', asOf}) {
  const rows = db.prepare(`SELECT id, generated_at AS generatedAt, cutoff_at AS cutoffAt, status
    FROM prediction_runs WHERE sport = ? AND season = ? AND generated_at <= ? ORDER BY generated_at DESC, id DESC LIMIT 3`).all(sport, season, asOf);
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function aggregateStatus(agents) {
  const failedAgents = Object.entries(agents).filter(([, value]) => ['failed', 'blocked'].includes(value.status)).map(([name]) => name);
  return {status: failedAgents.length ? 'partial' : 'completed', failedAgents};
}

function isRecoverableAgentFailure(run) {
  if (!run || run.status !== 'failed') return false;
  const msg = String(run.errorMessage || run.error || '').toLowerCase();
  return /busy|lock|timeout|deduplication|stale|eagain/.test(msg);
}

function runWithRecovery(fn, {maxAttempts = 2} = {}) {
  let attempts = 0;
  let last = null;
  while (attempts < maxAttempts) {
    attempts++;
    last = fn();
    if (last?.status !== 'failed' || !isRecoverableAgentFailure(last)) break;
  }
  return {run: last, attempts, recovered: attempts > 1 && last?.status === 'completed'};
}

function runHeadAnalyst(db, {sport = 'basketball', competition = 'global', season = '2026/27', now = new Date().toISOString(), horizonHours = DEFAULT_HORIZON_HOURS} = {}) {
  if (sport !== 'basketball') throw new Error('head analyst currently supports basketball only');
  assertGlobalCompetition(competition, 'head analyst');
  const asOf = timestamp(now);
  const hours = horizon(horizonHours);
  const revision = latestPredictionRevision(db, {sport, season, asOf});
  return runAgent(db, {
    agentName: 'head-analyst', agentVersion: '1', sport, competition, season,
    scope: {competition, asOf, horizonHours: hours, predictionRevision: revision}, now,
    execute: () => {
      const integrity = runDataIntegrityAgent(db, {sport, competition, season, now: asOf});
      if (integrity.status !== 'completed' || integrity.result?.publicationAllowed !== true) {
        return {status: 'blocked', asOf, horizonHours: hours, blockedBy: ['data-integrity'], integrity: {
          status: integrity.status, runId: integrity.id, publicationAllowed: integrity.result?.publicationAllowed ?? false,
        }};
      }
      const researchRec = runWithRecovery(() => runNBAResearchAgent(db, {sport, competition, season, now: asOf, horizonHours: hours}));
      const minutesRec = runWithRecovery(() => runPlayingMinutesAgent(db, {sport, competition, season, now: asOf, horizonHours: hours}));
      const research = researchRec.run;
      const minutes = minutesRec.run;
      const analyst = runPredictionAnalyst(db, {sport, competition, season, now: asOf, horizonHours: hours});
      const critic = runPredictionCritic(db, {sport, competition, season, now: asOf, horizonHours: hours});
      const agents = {
        integrity: {status: integrity.status, runId: integrity.id},
        research: {status: research.status, runId: research.id, attempts: researchRec.attempts, recovered: researchRec.recovered},
        minutes: {status: minutes.status, runId: minutes.id, attempts: minutesRec.attempts, recovered: minutesRec.recovered},
        analyst: {status: analyst.status, runId: analyst.id, skipReason: analyst.result?.skipReason || null, reason: analyst.result?.reason || null},
        critic: {status: critic.status, runId: critic.id, skipReason: critic.result?.skipReason || null, reason: critic.result?.reason || null},
      };
      const aggregate = aggregateStatus(agents);
      return {status: aggregate.status, asOf, horizonHours: hours, failedAgents: aggregate.failedAgents, agents};
    },
  });
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--season') args.season = argv[++index];
    else if (argv[index] === '--hours') args.horizonHours = Number(argv[++index]);
    else throw new Error(`unknown argument: ${argv[index]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runHeadAnalyst(db, {season, horizonHours: args.horizonHours});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return ['failed', 'blocked', 'partial'].includes(result.status) ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Head analyst failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {aggregateStatus, isRecoverableAgentFailure, latestPredictionRevision, main, runHeadAnalyst, runWithRecovery};
