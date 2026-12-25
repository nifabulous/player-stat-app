#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {runDataIntegrityAgent} = require('./agents/data-integrity');
const {runNBAResearchAgent} = require('./agents/nba-research');
const {runPlayingMinutesAgent} = require('./agents/playing-minutes');
const {runPredictionAnalyst} = require('./agents/prediction-analyst');
const {runPredictionCritic} = require('./agents/prediction-critic');
const {runPostGameAnalyst} = require('./agents/post-game');
const {runMarketIntelligenceAgent} = require('./agents/market-intelligence');
const {runHeadAnalyst} = require('./agents/head-analyst');
const {runStrategyResearch} = require('./agents/strategy-research');
const {runModelImprovementAgent} = require('./agents/model-improvement');
const {runTicketAnalysisAgent} = require('./agents/ticket-analysis');
const {runDailyBriefingAgent} = require('./agents/daily-briefing');
const {runThreePmSpecialist} = require('./agents/three-pm-specialist');
const {runPfSpecialist} = require('./agents/pf-specialist');
const {runBasketballStatSpecialist} = require('./agents/basketball-stat-specialist');
const {BASKETBALL_STAT_SPECS, listSupportedStats} = require('./agents/basketball-stat-specs');
const {answerAnalystQuestion} = require('./agents/conversational-analyst');
const {competitionLeague, resolveAgentAdapter, skippedAgentResult, supportsAgent} = require('./agents/sport-adapters');

const AGENT_NAMES = ['integrity', 'research', 'minutes', 'analyst', 'critic', 'postgame', 'market', 'head', 'strategy', 'model-improvement', 'ticket-analysis', 'briefing', 'three-pm', 'pf', ...listSupportedStats(), 'conversational'];
const AGENT_ALIASES = Object.freeze({'pf-specialist': 'pf', ...Object.fromEntries(Object.values(BASKETBALL_STAT_SPECS).map(spec => [spec.agentName, spec.key]))});

function validPredictionTimestamps({generatedAt, cutoffAt, now}) {
  const generatedMs = Date.parse(generatedAt);
  const cutoffMs = Date.parse(cutoffAt);
  const nowMs = Date.parse(now);
  return Number.isFinite(generatedMs) && Number.isFinite(cutoffMs) && Number.isFinite(nowMs)
    && cutoffMs <= generatedMs && generatedMs <= nowMs && cutoffMs <= nowMs;
}

function latestRunId(db, {sport = 'basketball', competition = 'global', season = '2026/27', now}) {
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('now must be a valid timestamp');
  const league = competitionLeague(competition);
  const filter = league ? 'sport = ? AND league = ? AND season = ?' : 'sport = ? AND season = ?';
  const args = league ? [sport, league, season] : [sport, season];
  const rows = db.prepare(`SELECT id, generated_at AS generatedAt, cutoff_at AS cutoffAt FROM prediction_runs WHERE ${filter} AND status = 'succeeded'`)
    .all(...args)
    .filter(row => validPredictionTimestamps({generatedAt: row.generatedAt, cutoffAt: row.cutoffAt, now}))
    .sort((left, right) => Date.parse(right.generatedAt) - Date.parse(left.generatedAt) || String(right.id).localeCompare(String(left.id)));
  return rows[0]?.id || null;
}

function validatePredictionRun(db, {runId, sport, competition = 'global', season, now}) {
  const row = db.prepare('SELECT sport, league, season, status, generated_at AS generatedAt, cutoff_at AS cutoffAt FROM prediction_runs WHERE id = ?').get(runId);
  if (!row) throw new Error('prediction run does not exist');
  if (row.sport !== sport || row.season !== season) throw new Error('prediction run is outside the requested sport or season');
  const league = competitionLeague(competition);
  if (league && row.league !== league) throw new Error('prediction run is outside the requested competition');
  if (row.status !== 'succeeded') throw new Error('prediction run is not successful');
  if (![row.generatedAt, row.cutoffAt, now].every(value => Number.isFinite(Date.parse(value)))) throw new Error('prediction run timestamps are invalid');
  if (Date.parse(row.cutoffAt) > Date.parse(row.generatedAt)) throw new Error('prediction run cutoff is after generation');
  if (!validPredictionTimestamps({generatedAt: row.generatedAt, cutoffAt: row.cutoffAt, now})) throw new Error('prediction run is after the invocation cutoff');
  return runId;
}

function runOne(db, name, options) {
  const {sport, competition, season, now, gameId, runId, horizonHours, minSample, question} = options;
  const adapter = resolveAgentAdapter({sport, competition});
  if (!supportsAgent(adapter, name)) return skippedAgentResult(adapter, name);
  const normalizedSport = adapter.sport;
  if (name === 'integrity') return runDataIntegrityAgent(db, {sport: normalizedSport, competition: adapter.competition, season, runId, now});
  if (name === 'research') return runNBAResearchAgent(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'minutes') return runPlayingMinutesAgent(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'analyst') return runPredictionAnalyst(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'critic') return runPredictionCritic(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'postgame') {
    const selectedRunId = runId
      ? validatePredictionRun(db, {runId, sport: normalizedSport, competition: adapter.competition, season, now})
      : latestRunId(db, {sport: normalizedSport, competition: adapter.competition, season, now});
    return runPostGameAnalyst(db, {sport: normalizedSport, competition: adapter.competition, season, runId: selectedRunId, gameId, now});
  }
  if (name === 'market') return runMarketIntelligenceAgent(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'head') return runHeadAnalyst(db, {sport: normalizedSport, competition: adapter.competition, season, now, horizonHours});
  if (name === 'strategy') return runStrategyResearch(db, {sport: normalizedSport, competition: adapter.competition, season, minSample, now});
  if (name === 'model-improvement') return runModelImprovementAgent(db, {sport: normalizedSport, competition: adapter.competition, season, minSample, now});
  if (name === 'ticket-analysis') return runTicketAnalysisAgent(db, {sport: normalizedSport, competition: adapter.competition, season, now});
  if (name === 'briefing') return runDailyBriefingAgent(db, {sport: normalizedSport, competition: adapter.competition, season, minSample, now});
  if (name === 'three-pm') return runThreePmSpecialist(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'pf') return runPfSpecialist(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (Object.hasOwn(BASKETBALL_STAT_SPECS, name)) return runBasketballStatSpecialist(db, {stat: name, sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});
  if (name === 'conversational') {
    if (!question) throw new Error('--question is required for conversational');
    return {status: 'completed', result: answerAnalystQuestion(db, {sport: normalizedSport, season, question, now})};
  }
  throw new Error(`unknown agent: ${name}`);
}

function runAgents(db, {agent = 'all', sport = 'basketball', competition = null, season = '2026/27', now = new Date().toISOString(), gameId = null, runId = null,
  horizonHours = 24, minSample = 15, question = null} = {}) {
  if (!Number.isFinite(Number(minSample)) || Number(minSample) < 1) throw new Error('minSample must be a positive number');
  const requestedAgent = AGENT_ALIASES[agent] || agent;
  const names = requestedAgent === 'all' ? AGENT_NAMES.filter(name => name !== 'conversational') : [requestedAgent];
  if (requestedAgent !== 'all' && !AGENT_NAMES.includes(requestedAgent)) throw new Error(`agent must be one of: ${[...AGENT_NAMES, ...Object.keys(AGENT_ALIASES)].join(', ')}, all`);
  return names.map(name => {
    try {
      const result = runOne(db, name, {sport, competition, season, now, gameId, runId, horizonHours, minSample, question});
      const status = result?.status === 'failed' ? 'failed'
        : ['blocked', 'partial'].includes(result?.status) ? result.status
        : result?.status === 'skipped' && ['agent-not-supported-for-sport', 'agent-not-scoped-to-competition'].includes(result?.reason) ? 'skipped' : 'succeeded';
      return {agent: name, status, result};
    }
    catch (error) { return {agent: name, status: 'failed', error: error.message}; }
  });
}

function parseArgs(argv = []) {
  const args = {agent: 'all', sport: 'basketball', competition: null, season: null, gameId: null, runId: null, horizonHours: 24, minSample: 15, question: null};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--agent') args.agent = argv[++i];
    else if (argv[i] === '--sport') args.sport = argv[++i];
    else if (argv[i] === '--competition') args.competition = argv[++i];
    else if (argv[i] === '--season') args.season = argv[++i];
    else if (argv[i] === '--game-id') args.gameId = argv[++i];
    else if (argv[i] === '--run-id') args.runId = argv[++i];
    else if (argv[i] === '--hours') args.horizonHours = Number(argv[++i]);
    else if (argv[i] === '--min-sample') args.minSample = Number(argv[++i]);
    else if (argv[i] === '--question') args.question = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (args.agent !== 'all' && !AGENT_NAMES.includes(args.agent) && !Object.prototype.hasOwnProperty.call(AGENT_ALIASES, args.agent)) throw new Error(`agent must be one of: ${[...AGENT_NAMES, ...Object.keys(AGENT_ALIASES)].join(', ')}, all`);
  resolveAgentAdapter({sport: args.sport, competition: args.competition});
  if (!Number.isFinite(args.horizonHours) || args.horizonHours < 1 || args.horizonHours > 72) throw new Error('--hours must be between 1 and 72');
  if (!Number.isFinite(args.minSample) || args.minSample < 1) throw new Error('--min-sample must be a positive number');
  return args;
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const adapter = resolveAgentAdapter({sport: args.sport, competition: args.competition});
  args.sport = adapter.sport;
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, adapter.sport).meta.season || '2026/27';
    const results = runAgents(db, {...args, season, now: new Date().toISOString()});
    process.stdout.write(`${JSON.stringify({season, results})}\n`);
    return results.some(result => ['failed', 'blocked', 'partial'].includes(result.status)) ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) { loadDotEnv(path.join(__dirname, '..', '.env')); try { process.exitCode = main(); } catch (error) { process.stderr.write(`Agent run failed: ${error.message}\n`); process.exitCode = 2; } }

module.exports = {AGENT_ALIASES, AGENT_NAMES, latestRunId, main, parseArgs, runAgents, runOne, validPredictionTimestamps, validatePredictionRun};
