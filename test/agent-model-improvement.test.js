'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {buildModelImprovementAnalysis, getModelImprovementReport, modelImprovementRevision, runModelImprovementAgent} = require('../server/agents/model-improvement');
const {answerAnalystQuestion} = require('../server/agents/conversational-analyst');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

test('buildModelImprovementAnalysis flags bias, spread, calibration, challenger advantage, minutes driver, and hotspots', () => {
  const analysis = buildModelImprovementAnalysis(
    {
      totals: {predictions: 40, settled: 40, played: 38, didNotPlay: 2, unsettled: 0, coverage: 1},
      metrics: {
        points: {count: 30, mae: 4.8, rmse: 6.1, bias: 1.6, intervalCoverage: 0.32},
        rebounds: {count: 10, mae: 2.1, rmse: 2.8, bias: 2.0, intervalCoverage: 0.25},
      },
      marketCalibration: {
        count: 35,
        brier: 0.24,
        buckets: [
          {bucket: 7, lower: 0.7, upper: 0.8, count: 20, meanProbability: 0.75, observedRate: 0.55, calibrationError: 0.2},
        ],
      },
      modelComparison: [
        {modelName: 'challenger', modelVersion: '2', settled: 20, pointsMae: 4.1},
        {modelName: 'rolling-form', modelVersion: '7', settled: 20, pointsMae: 4.9},
      ],
      byPlayer: [
        {playerId: 'p1', playerName: 'Volatile Scorer', predictions: 10, settled: 10, pointsMae: 7.4, praMae: 10.2},
        {playerId: 'p2', playerName: 'Steady Role', predictions: 10, settled: 10, pointsMae: 3.1, praMae: 4.5},
      ],
    },
    {
      summary: {analyzedSelections: 24, minutesErrors: 9, meanMinutesAbsError: 5.4},
    },
    {
      byMarket: [
        {key: 'threes', settledSelections: 18, calibrationError: 0.14, simulatedRoi: -0.16, accuracy: 0.44},
        {key: 'assists', settledSelections: 18, calibrationError: null, simulatedRoi: -0.12, accuracy: 0.45},
      ],
    },
    {minSample: 15},
  );

  const types = new Set(analysis.proposals.map(p => p.type));
  assert.equal(types.has('CALIBRATE_STAT_BIAS'), true);
  assert.equal(types.has('RECALIBRATE_INTERVAL_SPREAD'), true);
  assert.equal(types.has('CALIBRATE_MARKET_PROBABILITIES'), true);
  assert.equal(types.has('MODEL_COMPARISON_LEADER'), true);
  assert.equal(types.has('IMPROVE_MINUTES_MODEL'), true);
  assert.equal(types.has('MARKET_MODEL_RECALIBRATION'), true);
  assert.equal(types.has('MARKET_ROI_UNDERPERFORMANCE'), true);
  const assistsProposal = analysis.proposals.find(p => p.target === 'assists');
  assert.equal(assistsProposal.type, 'MARKET_ROI_UNDERPERFORMANCE');
  assert.ok(!assistsProposal.summary.includes('weak calibration'));
  // rebounds has count=10 < minSample=15, so it must not trigger a proposal
  assert.equal(analysis.proposals.some(p => p.target === 'rebounds'), false);
  assert.equal(analysis.playerHotspots.length, 1);
  assert.equal(analysis.playerHotspots[0].playerName, 'Volatile Scorer');
  assert.equal(analysis.weightedCalibrationError, 0.2);
});

test('runModelImprovementAgent persists idempotent run and getModelImprovementReport serves latest-run', () => {
  const db = openDb(':memory:');
  try {
    const preview = getModelImprovementReport(db, {sport: 'basketball', season: '2026/27', minSample: 15});
    assert.equal(preview.source, 'live-preview');
    assert.equal(preview.runId, null);

    const first = runModelImprovementAgent(db, {sport: 'basketball', season: '2026/27', minSample: 15, now: '2026-12-18T12:00:00.000Z'});
    assert.equal(first.status, 'completed');
    assert.equal(first.idempotent, false);

    const second = runModelImprovementAgent(db, {sport: 'basketball', season: '2026/27', minSample: 15, now: '2026-12-18T12:05:00.000Z'});
    assert.equal(second.idempotent, true);
    assert.equal(second.id, first.id);

    const report = getModelImprovementReport(db, {sport: 'basketball', season: '2026/27', minSample: 15});
    assert.equal(report.source, 'latest-run');
    assert.equal(report.runId, first.id);

    const chat = answerAnalystQuestion(db, {
      question: 'What model improvements are needed for bias and MAE?',
      sport: 'basketball',
      season: '2026/27',
    });
    assert.equal(chat.intent, 'model-improvement');
    assert.ok(chat.answer.includes('Model improvement (latest-run'));
    assert.ok(chat.citations.some(c => c.label === 'Model improvement'));
  } finally {
    db.close();
  }
});

test('GET /api/agents/model-improvement validates params and returns report', async () => {
  const db = openDb(':memory:');
  try {
    const capture = async urlString => {
      let statusCode = null;
      let payload = null;
      await handleAgentInsightsRequest({
        db,
        url: new URL(urlString, 'http://localhost:3000'),
        req: {method: 'GET'},
        readJsonBody: async () => ({}),
        send: (code, body) => {
          statusCode = code;
          payload = body;
        },
      });
      return {statusCode, payload};
    };

    const badSport = await capture('/api/agents/model-improvement?sport=football');
    assert.equal(badSport.statusCode, 400);

    const badSample = await capture('/api/agents/model-improvement?minSample=5');
    assert.equal(badSample.statusCode, 400);

    const ok = await capture('/api/agents/model-improvement?sport=basketball&season=2026%2F27&minSample=15');
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.payload.sport, 'basketball');
    assert.equal(ok.payload.minSample, 15);
    assert.ok(Array.isArray(ok.payload.proposals));
  } finally {
    db.close();
  }
});

test('runModelImprovementAgent rejects historical now before latest data and revision tracks byPlayer', () => {
  const db = openDb(':memory:');
  try {
    db.exec(`
      INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T14:00:00.000Z', '2026-12-18T14:00:00.000Z', 'succeeded', '{}');
    `);
    assert.throws(
      () => runModelImprovementAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T12:00:00.000Z'}),
      /now cannot precede the latest settled or analyzed data timestamp/,
    );
    const ok = runModelImprovementAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T14:00:00.000Z'});
    assert.equal(ok.status, 'completed');

    const baseEval = {
      totals: {settled: 10},
      metrics: {},
      marketCalibration: {count: 0, brier: null, buckets: []},
      modelComparison: [],
      byPlayer: [{playerId: 'p1', playerName: 'Player One', settled: 10, pointsMae: 4.0, praMae: 6.0}],
    };
    const changedEval = {
      ...baseEval,
      byPlayer: [{playerId: 'p1', playerName: 'Player One', settled: 10, pointsMae: 7.2, praMae: 10.5}],
    };
    assert.notEqual(
      modelImprovementRevision(baseEval, {summary: {}}, {byMarket: []}, 15),
      modelImprovementRevision(changedEval, {summary: {}}, {byMarket: []}, 15),
    );
  } finally {
    db.close();
  }
});
