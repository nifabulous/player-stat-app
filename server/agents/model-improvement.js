#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const {openDb, readSport} = require('../db');
const {loadDotEnv} = require('../env');
const {evaluatePredictions} = require('../prediction-evaluation');
const {getPostGameIntelligence} = require('../agent-postgame-report');
const {getAgentEffectiveness} = require('../agent-effectiveness');
const {recordAgentFindings} = require('./evidence');
const {runAgent} = require('./runner');
const {assertGlobalCompetition} = require('./sport-adapters');

const DEFAULT_MIN_SAMPLE = 15;
const BIAS_MEDIUM_THRESHOLD = 0.75;
const BIAS_HIGH_THRESHOLD = 1.5;
const INTERVAL_LOW_THRESHOLD = 0.42;
const INTERVAL_HIGH_THRESHOLD = 0.68;
const CALIBRATION_MEDIUM_THRESHOLD = 0.08;
const CALIBRATION_HIGH_THRESHOLD = 0.12;
const BRIER_ALERT_THRESHOLD = 0.25;

function roundOrNull(value, decimals = 4) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? null
    : Number(Number(value).toFixed(decimals));
}

function pctText(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? 'n/a'
    : `${(Number(value) * 100).toFixed(1)}%`;
}

function weightedCalibrationError(calibration) {
  const buckets = Array.isArray(calibration?.buckets) ? calibration.buckets : [];
  const total = buckets.reduce((sum, b) => sum + Number(b.count || 0), 0);
  if (!total) return null;
  const weightedSum = buckets.reduce((sum, b) => sum + Number(b.count || 0) * Number(b.calibrationError || 0), 0);
  return roundOrNull(weightedSum / total, 4);
}

/**
 * Builds deterministic model improvement diagnostics and proposals from settled
 * evaluation metrics, post-game error attributions, and market effectiveness.
 */
function buildModelImprovementAnalysis(evaluation, postgame, effectiveness, {minSample = DEFAULT_MIN_SAMPLE} = {}) {
  const proposals = [];
  const findings = [];
  const metricDiagnostics = [];

  for (const [stat, metric] of Object.entries(evaluation?.metrics || {})) {
    const count = Number(metric?.count || 0);
    if (!count) continue;
    const bias = roundOrNull(metric.bias, 3);
    const mae = roundOrNull(metric.mae, 3);
    const rmse = roundOrNull(metric.rmse, 3);
    const intervalCoverage = roundOrNull(metric.intervalCoverage, 4);
    metricDiagnostics.push({stat, count, mae, rmse, bias, intervalCoverage});

    if (count < minSample) continue;

    if (bias !== null && Math.abs(bias) >= BIAS_MEDIUM_THRESHOLD) {
      const severity = Math.abs(bias) >= BIAS_HIGH_THRESHOLD ? 'high' : 'medium';
      const direction = bias > 0 ? 'over-projecting' : 'under-projecting';
      const summary = `${stat} is systematically ${direction} by ${Math.abs(bias).toFixed(2)} (MAE ${mae ?? 'n/a'}, n=${count}).`;
      const recommendation = `recenter_${stat.toLowerCase()}_bias`;
      proposals.push({
        type: 'CALIBRATE_STAT_BIAS',
        target: stat,
        severity,
        sampleCount: count,
        metric: {bias, mae, rmse},
        summary,
        recommendation,
      });
      findings.push({findingType: 'MODEL_BIAS_DRIFT', severity, summary, recommendation, evidenceIds: []});
    }

    if (intervalCoverage !== null && (intervalCoverage < INTERVAL_LOW_THRESHOLD || intervalCoverage > INTERVAL_HIGH_THRESHOLD)) {
      const tooNarrow = intervalCoverage < INTERVAL_LOW_THRESHOLD;
      const severity = intervalCoverage < 0.35 ? 'high' : 'medium';
      const summary = `${stat} 50% interval coverage is ${pctText(intervalCoverage)} across ${count} settled predictions (${tooNarrow ? 'under-dispersed' : 'over-dispersed'}).`;
      const recommendation = `${tooNarrow ? 'widen' : 'tighten'}_${stat.toLowerCase()}_interval_spread`;
      proposals.push({
        type: 'RECALIBRATE_INTERVAL_SPREAD',
        target: stat,
        severity,
        sampleCount: count,
        metric: {intervalCoverage, mae},
        summary,
        recommendation,
      });
      findings.push({findingType: 'MODEL_SPREAD_MISCALIBRATION', severity, summary, recommendation, evidenceIds: []});
    }
  }

  const marketCal = evaluation?.marketCalibration || {count: 0, brier: null, buckets: []};
  const ece = weightedCalibrationError(marketCal);
  const brierScore = roundOrNull(marketCal.brier, 4);
  const calibrationBuckets = (marketCal.buckets || []).map(b => ({
    lower: b.lower,
    upper: b.upper,
    count: Number(b.count || 0),
    meanProbability: roundOrNull(b.meanProbability, 4),
    observedRate: roundOrNull(b.observedRate, 4),
    calibrationError: roundOrNull(b.calibrationError, 4),
  }));

  const miscalibratedBuckets = calibrationBuckets.filter(b => b.count >= minSample && (b.calibrationError || 0) >= CALIBRATION_MEDIUM_THRESHOLD);
  if (miscalibratedBuckets.length) {
    const worst = [...miscalibratedBuckets].sort((a, b) => b.calibrationError - a.calibrationError)[0];
    const severity = worst.calibrationError >= CALIBRATION_HIGH_THRESHOLD ? 'high' : 'medium';
    const gapDirection = (worst.meanProbability ?? 0) > (worst.observedRate ?? 0) ? 'overconfident' : 'underconfident';
    const summary = `Market probabilities in ${pctText(worst.lower)}-${pctText(worst.upper)} are ${gapDirection} (${pctText(worst.meanProbability)} predicted vs ${pctText(worst.observedRate)} hit rate, n=${worst.count}).`;
    proposals.push({
      type: 'CALIBRATE_MARKET_PROBABILITIES',
      target: 'marketCalibration',
      severity,
      sampleCount: worst.count,
      metric: {ece, brierScore, worstBucket: worst},
      summary,
      recommendation: 'recalibrate_market_probability_curve',
    });
    findings.push({
      findingType: 'MODEL_PROBABILITY_MISCALIBRATION',
      severity,
      summary,
      recommendation: 'recalibrate_market_probability_curve',
      evidenceIds: [],
    });
  } else if (Number(marketCal.count || 0) >= minSample && brierScore !== null && brierScore >= BRIER_ALERT_THRESHOLD) {
    const summary = `Overall market probability Brier score is elevated at ${brierScore.toFixed(4)} across ${marketCal.count} observations.`;
    proposals.push({
      type: 'CALIBRATE_MARKET_PROBABILITIES',
      target: 'brierScore',
      severity: 'medium',
      sampleCount: Number(marketCal.count),
      metric: {ece, brierScore},
      summary,
      recommendation: 'review_market_probability_calibration',
    });
    findings.push({
      findingType: 'MODEL_PROBABILITY_MISCALIBRATION',
      severity: 'medium',
      summary,
      recommendation: 'review_market_probability_calibration',
      evidenceIds: [],
    });
  }

  const eligibleModels = (evaluation?.modelComparison || [])
    .filter(m => Number(m.settled || 0) >= minSample && m.pointsMae !== null && Number.isFinite(Number(m.pointsMae)))
    .sort((a, b) => Number(a.pointsMae) - Number(b.pointsMae));
  if (eligibleModels.length >= 2) {
    const leader = eligibleModels[0];
    const runnerUp = eligibleModels[1];
    const maeGain = roundOrNull(Number(runnerUp.pointsMae) - Number(leader.pointsMae), 3);
    if (maeGain !== null && maeGain >= 0.25) {
      const summary = `${leader.modelName} v${leader.modelVersion} leads on points MAE (${Number(leader.pointsMae).toFixed(2)} vs ${Number(runnerUp.pointsMae).toFixed(2)} for ${runnerUp.modelName} v${runnerUp.modelVersion}).`;
      proposals.push({
        type: 'MODEL_COMPARISON_LEADER',
        target: `${leader.modelName}@${leader.modelVersion}`,
        severity: 'informational',
        sampleCount: Number(leader.settled),
        metric: {leaderPointsMae: leader.pointsMae, runnerUpPointsMae: runnerUp.pointsMae, maeGain},
        summary,
        recommendation: `evaluate_promoting_${String(leader.modelName).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      });
      findings.push({
        findingType: 'MODEL_CHALLENGER_ADVANTAGE',
        severity: 'informational',
        summary,
        recommendation: proposals.at(-1).recommendation,
        evidenceIds: [],
      });
    }
  }

  const pg = postgame?.summary || {};
  if (Number(pg.analyzedSelections || 0) >= minSample && Number(pg.minutesErrors || 0) / Number(pg.analyzedSelections) >= 0.25) {
    const missRate = roundOrNull(Number(pg.minutesErrors) / Number(pg.analyzedSelections), 4);
    const summary = `${pg.minutesErrors} of ${pg.analyzedSelections} settled selections (${pctText(missRate)}) had 5+ minute misses (mean abs error ${pg.meanMinutesAbsError ?? 'n/a'} min).`;
    proposals.push({
      type: 'IMPROVE_MINUTES_MODEL',
      target: 'minutes',
      severity: missRate >= 0.35 ? 'high' : 'medium',
      sampleCount: Number(pg.analyzedSelections),
      metric: {minutesErrors: pg.minutesErrors, missRate, meanMinutesAbsError: pg.meanMinutesAbsError ?? null},
      summary,
      recommendation: 'refine_rotation_and_minutes_features',
    });
    findings.push({
      findingType: 'MODEL_MINUTES_ERROR_DRIVER',
      severity: missRate >= 0.35 ? 'high' : 'medium',
      summary,
      recommendation: 'refine_rotation_and_minutes_features',
      evidenceIds: [],
    });
  }

  for (const row of effectiveness?.byMarket || []) {
    if (Number(row.settledSelections || 0) < minSample) continue;
    const calErr = roundOrNull(row.calibrationError, 4);
    const roi = roundOrNull(row.simulatedRoi, 4);
    const hasCalGap = calErr !== null && calErr >= CALIBRATION_MEDIUM_THRESHOLD;
    const hasRoiGap = roi !== null && roi <= -0.08;
    if (!hasCalGap && !hasRoiGap) continue;
    const slug = String(row.key).toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const severity = (calErr !== null && calErr >= CALIBRATION_HIGH_THRESHOLD) || (roi !== null && roi <= -0.15) ? 'high' : 'medium';
    const type = hasCalGap ? 'MARKET_MODEL_RECALIBRATION' : 'MARKET_ROI_UNDERPERFORMANCE';
    const summary = hasCalGap
      ? `Market ${row.key} shows ${pctText(calErr)} calibration error and ${pctText(roi)} simulated ROI (n=${row.settledSelections}).`
      : `Market ${row.key} delivered ${pctText(roi)} simulated ROI across ${row.settledSelections} settled selections (calibration error ${calErr !== null ? pctText(calErr) : 'n/a'}).`;
    const recommendation = hasCalGap ? `recalibrate_market_${slug}` : `review_market_edge_thresholds_${slug}`;
    proposals.push({
      type,
      target: row.key,
      severity,
      sampleCount: Number(row.settledSelections),
      metric: {calibrationError: calErr, simulatedRoi: roi, accuracy: row.accuracy ?? null},
      summary,
      recommendation,
    });
    findings.push({
      findingType: 'MODEL_MARKET_GAP',
      severity,
      summary,
      recommendation,
      evidenceIds: [],
    });
  }

  const hotspotMin = Math.max(5, Math.floor(minSample / 2));
  const playerHotspots = (evaluation?.byPlayer || [])
    .filter(p => Number(p.settled || 0) >= hotspotMin && ((p.pointsMae !== null && Number(p.pointsMae) >= 6.5) || (p.praMae !== null && Number(p.praMae) >= 9.0)))
    .sort((a, b) => (Number(b.pointsMae || 0) + Number(b.praMae || 0)) - (Number(a.pointsMae || 0) + Number(a.praMae || 0)))
    .slice(0, 10);

  return {
    minSample,
    totals: evaluation?.totals || {predictions: 0, settled: 0, played: 0, didNotPlay: 0, unsettled: 0, coverage: 0},
    weightedCalibrationError: ece,
    brierScore,
    metricDiagnostics,
    calibrationBuckets,
    modelComparison: evaluation?.modelComparison || [],
    playerHotspots,
    proposals,
    findings,
  };
}

function modelImprovementRevision(evaluation, postgame, effectiveness, minSample) {
  return crypto.createHash('sha256').update(JSON.stringify({
    minSample,
    totals: evaluation?.totals,
    metrics: evaluation?.metrics,
    marketCalibration: evaluation?.marketCalibration,
    modelComparison: evaluation?.modelComparison,
    byPlayer: evaluation?.byPlayer,
    postgameSummary: postgame?.summary,
    byMarket: effectiveness?.byMarket,
  })).digest('hex');
}

function latestObservedDataTimestamp(db, {sport, season}) {
  const candidates = [
    db.prepare(`SELECT MAX(generated_at) AS ts FROM prediction_runs WHERE sport = ? AND season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(s.created_at) AS ts
      FROM prediction_selections s
      JOIN prediction_runs pr ON pr.id = s.run_id
      WHERE pr.sport = ? AND pr.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(pgl.updated_at) AS ts
      FROM player_game_lines pgl
      JOIN games g ON g.id = pgl.game_id
      WHERE g.sport = ? AND g.season = ?`).get(sport, season)?.ts,
    db.prepare(`SELECT MAX(COALESCE(completed_at, started_at)) AS ts
      FROM agent_runs
      WHERE sport = ? AND season = ? AND agent_name IN ('post-game', 'prediction-analyst', 'prediction-critic')`).get(sport, season)?.ts,
  ].filter(Boolean);
  let latestMs = null;
  for (const raw of candidates) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) latestMs = ms;
  }
  return latestMs;
}

function loadInputs(db, {sport, season}) {
  const evaluation = evaluatePredictions(db, {sport, season, scope: 'season'});
  const postgame = getPostGameIntelligence(db, {sport, season, limit: 200});
  const effectiveness = getAgentEffectiveness(db, {sport, season});
  return {evaluation, postgame, effectiveness};
}

function runModelImprovementAgent(db, {sport = 'basketball', competition = 'global', season = '2026/27', minSample = DEFAULT_MIN_SAMPLE, now = new Date().toISOString()} = {}) {
  if (sport !== 'basketball') throw new Error('model improvement agent currently supports basketball only');
  assertGlobalCompetition(competition, 'model improvement agent');
  const safeMinSample = Math.max(1, Math.min(100, Number(minSample) || DEFAULT_MIN_SAMPLE));
  const parsedNow = new Date(now);
  if (!Number.isFinite(parsedNow.getTime())) throw new Error('now must be a valid timestamp');
  const asOf = parsedNow.toISOString();
  const latestDataMs = latestObservedDataTimestamp(db, {sport, season});
  if (latestDataMs !== null && parsedNow.getTime() < latestDataMs) {
    throw new Error('now cannot precede the latest settled or analyzed data timestamp');
  }
  const {evaluation, postgame, effectiveness} = loadInputs(db, {sport, season});
  const analysis = buildModelImprovementAnalysis(evaluation, postgame, effectiveness, {minSample: safeMinSample});
  const revision = modelImprovementRevision(evaluation, postgame, effectiveness, safeMinSample);

  return runAgent(db, {
    agentName: 'model-improvement',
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
        totals: analysis.totals,
        weightedCalibrationError: analysis.weightedCalibrationError,
        brierScore: analysis.brierScore,
        metricDiagnostics: analysis.metricDiagnostics,
        calibrationBuckets: analysis.calibrationBuckets,
        modelComparison: analysis.modelComparison,
        playerHotspots: analysis.playerHotspots,
        proposals: analysis.proposals,
      };
    },
  });
}

function getModelImprovementReport(db, {sport = 'basketball', season = '2026/27', minSample = DEFAULT_MIN_SAMPLE} = {}) {
  if (sport !== 'basketball') throw new Error('model improvement agent currently supports basketball only');
  const safeMinSample = Math.max(1, Math.min(100, Number(minSample) || DEFAULT_MIN_SAMPLE));
  const latestRun = db.prepare(`SELECT id, started_at AS startedAt, completed_at AS completedAt, scope_json AS scopeJson, result_json AS resultJson
    FROM agent_runs
    WHERE sport = ? AND season = ? AND agent_name = 'model-improvement' AND status = 'completed'
      AND CAST(json_extract(scope_json, '$.minSample') AS INTEGER) = ?
    ORDER BY COALESCE(completed_at, started_at) DESC, id DESC
    LIMIT 1`).get(sport, season, safeMinSample);

  const {evaluation, postgame, effectiveness} = loadInputs(db, {sport, season});
  const currentRevision = modelImprovementRevision(evaluation, postgame, effectiveness, safeMinSample);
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
      totals: parsed.totals || evaluation.totals,
      weightedCalibrationError: parsed.weightedCalibrationError ?? null,
      brierScore: parsed.brierScore ?? null,
      metricDiagnostics: parsed.metricDiagnostics || [],
      calibrationBuckets: parsed.calibrationBuckets || [],
      modelComparison: parsed.modelComparison || [],
      playerHotspots: parsed.playerHotspots || [],
      proposals: parsed.proposals || [],
    };
  }

  const live = buildModelImprovementAnalysis(evaluation, postgame, effectiveness, {minSample: safeMinSample});
  return {
    sport,
    season,
    source: 'live-preview',
    runId: null,
    generatedAt: new Date().toISOString(),
    minSample: live.minSample,
    totals: live.totals,
    weightedCalibrationError: live.weightedCalibrationError,
    brierScore: live.brierScore,
    metricDiagnostics: live.metricDiagnostics,
    calibrationBuckets: live.calibrationBuckets,
    modelComparison: live.modelComparison,
    playerHotspots: live.playerHotspots,
    proposals: live.proposals,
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
    const result = runModelImprovementAgent(db, {sport: 'basketball', season, minSample: args.minSample ?? DEFAULT_MIN_SAMPLE});
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.status === 'failed' ? 1 : 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '..', '.env'));
  try { process.exitCode = main(); } catch (error) { process.stderr.write(`Model improvement failed: ${error.message}\n`); process.exitCode = 2; }
}

module.exports = {buildModelImprovementAnalysis, getModelImprovementReport, modelImprovementRevision, runModelImprovementAgent};
