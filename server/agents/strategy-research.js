#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {getAgentEffectiveness} = require('../agent-effectiveness');
const {getPostGameIntelligence} = require('../agent-postgame-report');
const {recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_MIN_SAMPLE = 15;
const STRATEGY_ALPHA = 0.05;

function logGamma(z) {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.001208650973866179, -0.000005395239384953,
  ];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < c.length; j++) ser += c[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}

function betacf(a, b, x) {
  const maxIter = 200;
  const eps = 3e-7;
  const fpMin = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

function regularizedIncompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** One-sided Student's t p-value P(T_df >= t) for cluster-robust inference. */
function studentTOneSidedPValue(t, df) {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df < 1) return 1;
  if (t <= 0) return 1;
  const x = df / (df + (t * t));
  return Math.min(1, Math.max(0, 0.5 * regularizedIncompleteBeta(df / 2, 0.5, x)));
}

function roundOrNull(value, decimals = 4) {
  return value === null || !Number.isFinite(value) ? null : Number(value.toFixed(decimals));
}

function pctText(value) {
  return value === null || !Number.isFinite(value) ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function holmBonferroniSelect(candidates, alpha = STRATEGY_ALPHA) {
  const sorted = [...candidates].sort((a, b) => a.pValue - b.pValue);
  const m = sorted.length;
  const selected = [];
  let runningMaxAdj = 0;
  for (let i = 0; i < m; i++) {
    const c = sorted[i];
    const adj = Math.min(1, c.pValue * (m - i));
    runningMaxAdj = Math.max(runningMaxAdj, adj);
    if (runningMaxAdj > alpha) break;
    selected.push({...c, adjustedPValue: runningMaxAdj});
  }
  return selected;
}

function buildStrategyAnalysis(effectiveness, postgame, {minSample = DEFAULT_MIN_SAMPLE} = {}) {
  const opportunities = [];
  const risks = [];
  const recommendations = [];
  const findings = [];

  const minClusters = Math.max(8, Math.min(12, Math.ceil(minSample * 0.6)));
  const allHypotheses = [];
  const calibrationAlerts = [];
  const collectSegment = (dimension, row) => {
    const base = row.baseline || {};
    const settled = Number(base.settledSelections || 0);
    const roi = base.simulatedRoiRaw ?? base.simulatedRoi;
    if (settled < minSample || roi === null || !Number.isFinite(Number(roi))) return;
    const roiVal = Number(roi);
    const clusters = Number(base.roiClusters ?? 0);
    const seRaw = base.roiStdErrRaw ?? base.roiStdErr;
    const se = seRaw !== null && Number.isFinite(Number(seRaw)) ? Number(seRaw) : null;
    const eceRaw = base.calibrationErrorRaw ?? base.calibrationError;
    const ece = eceRaw !== null && Number.isFinite(Number(eceRaw)) ? Number(eceRaw) : null;
    // Require sufficient independent game clusters and positive cluster-robust variance before inferential testing.
    if (clusters >= minClusters && se !== null && se > 0) {
      allHypotheses.push({kind: 'opportunity', dimension, row, base, roiVal, settled, clusters, se, pValue: studentTOneSidedPValue(roiVal / se, clusters - 1)});
      allHypotheses.push({kind: 'risk', dimension, row, base, roiVal, settled, clusters, se, pValue: studentTOneSidedPValue(-roiVal / se, clusters - 1)});
    }
    if (clusters >= minClusters && ece !== null && ece >= 0.12) {
      calibrationAlerts.push({
        dimension,
        segment: row.key,
        settledSelections: settled,
        roiClusters: clusters,
        accuracy: base.accuracy,
        simulatedRoi: base.simulatedRoi,
        calibrationError: base.calibrationError,
        descriptive: true,
        summary: `${dimension} ${row.key} showed elevated calibration error (ECE ${base.calibrationError}) across ${settled} settled selections (${clusters} games).`,
      });
    }
  };

  for (const row of effectiveness.byMarket || []) collectSegment('Market', row);
  for (const row of effectiveness.byConfidenceBand || []) collectSegment('Band', row);

  // Single Holm-Bonferroni FWER family covering all inferential upside and downside segment claims.
  for (const c of holmBonferroniSelect(allHypotheses, STRATEGY_ALPHA)) {
    if (c.kind === 'opportunity' && c.roiVal >= 0.05) {
      opportunities.push({
        dimension: c.dimension,
        segment: c.row.key,
        settledSelections: c.settled,
        roiClusters: c.clusters,
        roiStdErr: roundOrNull(c.se),
        pValue: roundOrNull(c.pValue, 6),
        adjustedPValue: roundOrNull(c.adjustedPValue, 6),
        accuracy: c.base.accuracy,
        simulatedRoi: c.base.simulatedRoi,
        calibrationError: c.base.calibrationError,
      });
      findings.push({
        findingType: 'STRATEGY_OPPORTUNITY',
        severity: c.roiVal >= 0.12 ? 'medium' : 'informational',
        summary: `${c.dimension} ${c.row.key} delivered ${pctText(c.base.simulatedRoi)} ROI across ${c.settled} settled selections (${c.clusters} games, Holm p=${roundOrNull(c.adjustedPValue, 4)}, ${pctText(c.base.accuracy)} accuracy).`,
        recommendation: `prioritize_${c.dimension.toLowerCase()}_${String(c.row.key).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        evidenceIds: [],
      });
    } else if (c.kind === 'risk' && c.roiVal <= -0.05) {
      risks.push({
        dimension: c.dimension,
        segment: c.row.key,
        settledSelections: c.settled,
        roiClusters: c.clusters,
        roiStdErr: roundOrNull(c.se),
        pValue: roundOrNull(c.pValue, 6),
        adjustedPValue: roundOrNull(c.adjustedPValue, 6),
        accuracy: c.base.accuracy,
        simulatedRoi: c.base.simulatedRoi,
        calibrationError: c.base.calibrationError,
      });
      findings.push({
        findingType: 'STRATEGY_RISK',
        severity: c.roiVal <= -0.12 ? 'high' : 'medium',
        summary: `${c.dimension} ${c.row.key} underperformed at ${pctText(c.base.simulatedRoi)} ROI across ${c.settled} settled selections (${c.clusters} games, Holm p=${roundOrNull(c.adjustedPValue, 4)}).`,
        recommendation: `review_or_tighten_${c.dimension.toLowerCase()}_${String(c.row.key).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
        evidenceIds: [],
      });
    }
  }
  const testedCount = allHypotheses.length;

  const base = effectiveness.cohorts?.baseline || {};
  const both = effectiveness.cohorts?.analystCritic || {};
  const roiDelta = base.simulatedRoi !== null && both.simulatedRoi !== null
    ? roundOrNull(both.simulatedRoi - base.simulatedRoi)
    : null;

  if (roiDelta !== null && (both.settledSelections || 0) >= minSample) {
    const positive = roiDelta > 0;
    recommendations.push({
      type: 'AGENT_GATE_SIGNAL',
      severity: positive ? 'informational' : 'medium',
      summary: `Analyst + Critic ROI delta vs Baseline is ${roiDelta >= 0 ? '+' : ''}${pctText(roiDelta)} (${both.settledSelections} settled).`,
      recommendation: positive ? 'keep_analyst_critic_gate' : 'audit_critic_thresholds',
    });
    findings.push({
      findingType: 'AGENT_GATE_SIGNAL',
      severity: positive ? 'informational' : 'medium',
      summary: recommendations.at(-1).summary,
      recommendation: recommendations.at(-1).recommendation,
      evidenceIds: [],
    });
  }

  const rej = effectiveness.rejections || {};
  if ((rej.settledRejected || 0) >= minSample && rej.rejectionPrecision !== null && rej.rejectionPrecision < 0.5) {
    const summary = `Rejection precision is ${pctText(rej.rejectionPrecision)} (${rej.winningIncorrectlyRejected} wins rejected vs ${rej.losingCorrectlyRejected} losses rejected).`;
    recommendations.push({type: 'REJECTION_CALIBRATION', severity: 'high', summary, recommendation: 'relax_over_strict_rejection_rules'});
    findings.push({findingType: 'STRATEGY_RISK', severity: 'high', summary, recommendation: 'relax_over_strict_rejection_rules', evidenceIds: []});
  }

  const pg = postgame.summary || {};
  if ((pg.analyzedSelections || 0) >= minSample && (pg.minutesErrors || 0) / pg.analyzedSelections >= 0.3) {
    const summary = `${pg.minutesErrors} of ${pg.analyzedSelections} settled post-game selections had 5+ minute projection misses.`;
    recommendations.push({type: 'MINUTES_SENSITIVITY', severity: 'medium', summary, recommendation: 'tighten_minutes_volatility_filter'});
    findings.push({findingType: 'POSTGAME_PATTERN', severity: 'medium', summary, recommendation: 'tighten_minutes_volatility_filter', evidenceIds: []});
  }

  return {
    minSample,
    analyzedSelections: Number(base.totalSelections || 0),
    settledSelections: Number(base.settledSelections || 0),
    methodology: {
      uncertainty: 'game-clustered-liang-zeger-t',
      multipleTesting: 'holm-bonferroni',
      alpha: STRATEGY_ALPHA,
      minClusters,
      testedSegments: testedCount,
    },
    roiDelta,
    rejectionPrecision: rej.rejectionPrecision ?? null,
    opportunities,
    risks,
    calibrationAlerts,
    recommendations,
    findings,
  };
}

function strategyRevision(effectiveness, postgame, minSample) {
  return crypto.createHash('sha256').update(JSON.stringify({
    minSample,
    cohorts: effectiveness.cohorts,
    rejections: effectiveness.rejections,
    byMarket: effectiveness.byMarket,
    byConfidenceBand: effectiveness.byConfidenceBand,
    postgameSummary: postgame.summary,
  })).digest('hex');
}

function runStrategyResearch(db, {sport = 'basketball', competition = 'global', season = '2026/27', minSample = DEFAULT_MIN_SAMPLE, now = new Date().toISOString()} = {}) {
  if (sport !== 'basketball') throw new Error('strategy research currently supports basketball only');
  assertGlobalCompetition(competition, 'strategy research');
  const safeMinSample = Math.max(1, Math.min(100, Number(minSample) || DEFAULT_MIN_SAMPLE));
  const asOf = new Date(now).toISOString();
  const effectiveness = getAgentEffectiveness(db, {sport, season});
  const postgame = getPostGameIntelligence(db, {sport, season, limit: 200});
  const analysis = buildStrategyAnalysis(effectiveness, postgame, {minSample: safeMinSample});
  const revision = strategyRevision(effectiveness, postgame, safeMinSample);

  return runAgent(db, {
    agentName: 'strategy-research',
    agentVersion: '1',
    sport,
    competition,
    season,
    scope: {competition, minSample: safeMinSample, revision},
    now: asOf,
    execute: ({id: agentRunId}) => {
      if (analysis.findings.length) {
        recordAgentFindings(db, {agentRunId, findings: analysis.findings, now: asOf});
      }
      return {
        status: 'completed',
        minSample: safeMinSample,
        analyzedSelections: analysis.analyzedSelections,
        settledSelections: analysis.settledSelections,
        roiDelta: analysis.roiDelta,
        rejectionPrecision: analysis.rejectionPrecision,
        opportunities: analysis.opportunities,
        risks: analysis.risks,
        calibrationAlerts: analysis.calibrationAlerts,
        recommendations: analysis.recommendations,
      };
    },
  });
}

function getStrategyReport(db, {sport = 'basketball', season = '2026/27', minSample = DEFAULT_MIN_SAMPLE} = {}) {
  if (sport !== 'basketball') throw new Error('strategy research currently supports basketball only');
  const safeMinSample = Math.max(1, Math.min(100, Number(minSample) || DEFAULT_MIN_SAMPLE));
  const latestRun = db.prepare(`SELECT id, started_at AS startedAt, completed_at AS completedAt, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'strategy-research' AND status = 'completed'
      AND CAST(json_extract(scope_json, '$.minSample') AS INTEGER) = ?
    ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
    LIMIT 1`).get(sport, season, safeMinSample);

  const effectiveness = getAgentEffectiveness(db, {sport, season});
  const postgame = getPostGameIntelligence(db, {sport, season, limit: 200});
  const currentRevision = strategyRevision(effectiveness, postgame, safeMinSample);
  let latestRevision = null;
  try { latestRevision = latestRun?.scopeJson ? JSON.parse(latestRun.scopeJson)?.revision || null : null; } catch {}

  if (latestRun?.resultJson && latestRevision === currentRevision) {
    const parsed = JSON.parse(latestRun.resultJson);
    return {
      sport,
      season,
      source: 'latest-run',
      runId: latestRun.id,
      generatedAt: latestRun.completedAt || latestRun.startedAt,
      minSample: Number(parsed.minSample || safeMinSample),
      analyzedSelections: Number(parsed.analyzedSelections || 0),
      settledSelections: Number(parsed.settledSelections || 0),
      roiDelta: parsed.roiDelta ?? null,
      rejectionPrecision: parsed.rejectionPrecision ?? null,
      opportunities: parsed.opportunities || [],
      risks: parsed.risks || [],
      calibrationAlerts: parsed.calibrationAlerts || [],
      recommendations: parsed.recommendations || [],
      byMarket: effectiveness.byMarket || [],
      byConfidenceBand: effectiveness.byConfidenceBand || [],
    };
  }

  const live = buildStrategyAnalysis(effectiveness, postgame, {minSample: safeMinSample});
  return {
    sport,
    season,
    source: 'live-preview',
    runId: null,
    generatedAt: new Date().toISOString(),
    minSample: live.minSample,
    analyzedSelections: live.analyzedSelections,
    settledSelections: live.settledSelections,
    roiDelta: live.roiDelta,
    rejectionPrecision: live.rejectionPrecision,
    opportunities: live.opportunities,
    risks: live.risks,
    calibrationAlerts: live.calibrationAlerts,
    recommendations: live.recommendations,
    byMarket: effectiveness.byMarket || [],
    byConfidenceBand: effectiveness.byConfidenceBand || [],
  };
}

function main(argv = process.argv.slice(2), env = process.env) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--season') args.season = argv[++i];
    else if (argv[i] === '--min-sample') args.minSample = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  const db = openDb(env.PSL_DB || path.join(__dirname, '..', '..', 'data', 'app.db'));
  try {
    const season = args.season || readSport(db, 'basketball').meta.season || '2026/27';
    const result = runStrategyResearch(db, {sport: 'basketball', season, minSample: args.minSample ?? DEFAULT_MIN_SAMPLE});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Strategy research failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {buildStrategyAnalysis, getStrategyReport, runStrategyResearch};
