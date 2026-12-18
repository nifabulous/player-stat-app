'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const {getStrategyReport, runStrategyResearch} = require('../server/agents/strategy-research');

function seedStrategyFixture(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-2', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-3', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-4', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-5', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-6', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-7', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z'),
    ('g-8', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
    ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
    ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}')`).run();

  // 8 rebounds selections across 8 games (7 wins, 1 loss -> opportunity) + 8 points selections across 8 games (7 losses, 1 small win -> risk)
  const insertSel = db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at) VALUES (?, ?, 'pp-1', 'pr-1', ?, 'p-1', 'stake', '2026-12-18T00:00:00.000Z', ?, 'over', 5.5, 2.2, ?, '{}', '2026-12-18T00:00:00.000Z')`);
  const insertRes = db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, profit, graded_at, payload_json) VALUES (?, 1, ?, ?, '2026-12-18T04:00:00.000Z', '{}')`);
  for (const [id, gameId, market, prob, status, profit] of [
    ['s-r1', 'g-1', 'rebounds', 0.80, 'won', 1.2],
    ['s-r2', 'g-2', 'rebounds', 0.80, 'won', 1.2],
    ['s-r3', 'g-3', 'rebounds', 0.80, 'won', 1.2],
    ['s-r4', 'g-4', 'rebounds', 0.80, 'won', 1.2],
    ['s-r5', 'g-5', 'rebounds', 0.80, 'won', 1.2],
    ['s-r6', 'g-6', 'rebounds', 0.80, 'won', 1.2],
    ['s-r7', 'g-7', 'rebounds', 0.80, 'won', 1.2],
    ['s-r8', 'g-8', 'rebounds', 0.80, 'lost', -1.0],
    ['s-p1', 'g-1', 'points', 0.72, 'lost', -1.0],
    ['s-p2', 'g-2', 'points', 0.72, 'lost', -1.0],
    ['s-p3', 'g-3', 'points', 0.72, 'lost', -1.0],
    ['s-p4', 'g-4', 'points', 0.72, 'lost', -1.0],
    ['s-p5', 'g-5', 'points', 0.72, 'lost', -1.0],
    ['s-p6', 'g-6', 'points', 0.72, 'lost', -1.0],
    ['s-p7', 'g-7', 'points', 0.72, 'lost', -1.0],
    ['s-p8', 'g-8', 'points', 0.72, 'won', 0.1],
  ]) {
    insertSel.run(id, `k-${id}`, gameId, market, prob);
    insertRes.run(id, status, profit);
  }
}

test('runStrategyResearch identifies opportunities, risks, and persists findings idempotently', () => {
  const db = openDb(':memory:');
  try {
    seedStrategyFixture(db);
    const preview = getStrategyReport(db, {sport: 'basketball', season: '2026/27', minSample: 2});
    assert.equal(preview.source, 'live-preview');
    assert.equal(preview.opportunities.length >= 1, true);
    assert.equal(preview.risks.length >= 1, true);

    const first = runStrategyResearch(db, {sport: 'basketball', season: '2026/27', minSample: 2, now: '2026-12-18T05:00:00.000Z'});
    assert.equal(first.status, 'completed');
    assert.equal(first.idempotent, false);
    const second = runStrategyResearch(db, {sport: 'basketball', season: '2026/27', minSample: 2, now: '2026-12-18T05:01:00.000Z'});
    assert.equal(second.idempotent, true);

    const persisted = getStrategyReport(db, {sport: 'basketball', season: '2026/27', minSample: 2});
    assert.equal(persisted.source, 'latest-run');
    assert.ok(persisted.opportunities.some(o => o.segment === 'rebounds'));
    assert.ok(persisted.risks.some(r => r.segment === 'points'));

    const higherThreshold = getStrategyReport(db, {sport: 'basketball', season: '2026/27', minSample: 20});
    assert.equal(higherThreshold.source, 'live-preview');
    assert.equal(higherThreshold.minSample, 20);
    assert.equal(higherThreshold.opportunities.length, 0);

    // Adding a new settled selection invalidates the stored run's revision and serves a refreshed preview.
    db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at)
      VALUES ('s-r9', 'k-r9', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'rebounds', 'over', 6.5, 2.0, 0.80, '{}', '2026-12-18T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, profit, graded_at, payload_json)
      VALUES ('s-r9', 1, 'won', 1.0, '2026-12-18T04:00:00.000Z', '{}')`).run();
    const refreshed = getStrategyReport(db, {sport: 'basketball', season: '2026/27', minSample: 2});
    assert.equal(refreshed.source, 'live-preview');
    assert.equal(refreshed.analyzedSelections, 17);
    const findingCount = db.prepare('SELECT COUNT(*) AS c FROM agent_findings WHERE agent_run_id = ?').get(first.id).c;
    assert.ok(findingCount >= 2);
  } finally {
    db.close();
  }
});

test('GET /api/agents/strategy returns 200 and validates params', async () => {
  const db = openDb(':memory:');
  seedStrategyFixture(db);
  runStrategyResearch(db, {sport: 'basketball', season: '2026/27', minSample: 15, now: '2026-12-18T05:00:00.000Z'});
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = await fetch(`${base}/api/agents/strategy?sport=basketball&season=2026%2F27&minSample=15`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.source, 'latest-run');

    const badSample = await fetch(`${base}/api/agents/strategy?minSample=5`);
    assert.equal(badSample.status, 400);

    const badSport = await fetch(`${base}/api/agents/strategy?sport=football`);
    assert.equal(badSport.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('loadAiStrategy preserves newer request loading state and clears cross-sport cache', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-strategy.js'), 'utf8');
  const pending = [];
  const context = {
    AbortController,
    state: {
      sport: 'basketball',
      insightsSection: 'strategy',
      aiStrategy: {data: null, season: null, loading: false, error: null},
      aiStrategyRequestToken: 0,
      aiStrategyAbortController: null,
    },
    seasonFor: () => '2026/27',
    esc: s => String(s),
    fmtInt: v => String(v),
    insightTone: () => 'ok',
    insightInt: v => String(v),
    insightPct: v => String(v),
    insightNum: v => String(v),
    insightTime: v => String(v),
    renderAiInsights: () => {},
    fetch: (_url, {signal}) => new Promise((resolve, reject) => {
      const entry = {resolve, reject};
      signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
      pending.push(entry);
    }),
  };
  vm.runInNewContext(source, context);
  const first = context.loadAiStrategy();
  const second = context.loadAiStrategy({force: true});
  await first;
  assert.equal(context.state.aiStrategy.loading, true);
  pending[1].resolve({ok: true, status: 200, json: async () => ({source: 'latest-run', opportunities: [], risks: [], recommendations: []})});
  await second;
  assert.equal(context.state.aiStrategy.loading, false);
  assert.equal(context.state.aiStrategy.data.source, 'latest-run');

  context.state.aiStrategy.data = {
    source: 'latest-run',
    season: '2026/27',
    generatedAt: '2026-12-18T05:00:00.000Z',
    minSample: 15,
    analyzedSelections: 10,
    settledSelections: 10,
    opportunities: [],
    risks: [],
    calibrationAlerts: [{dimension: 'Market', segment: 'assists', settledSelections: 10, accuracy: 0.6, simulatedRoi: 0.02, calibrationError: 0.18}],
    recommendations: [],
  };
  const renderedHtml = context.renderStrategySection();
  assert.match(renderedHtml, /Calibration watch/i);
  assert.match(renderedHtml, /assists/);

  context.state.sport = 'football';
  assert.match(context.renderStrategySection(), /supports basketball only/i);
  await context.loadAiStrategy();
  assert.equal(context.state.aiStrategy.data, null);
});

test('cluster-aware SE rejects correlated single-game and two-game selections under Holm-Bonferroni', () => {
  const {buildStrategyAnalysis} = require('../server/agents/strategy-research');
  const {computeCohortMetrics} = require('../server/agent-effectiveness');

  const singleGameRows = Array.from({length: 6}, (_, i) => ({
    selectionId: `sg-${i}`, gameId: 'g-1', playerId: `p-${i}`, resultStatus: 'won', profit: 1.0, odds: 2.0, modelProbability: 0.8,
  }));
  const singleGameMetrics = computeCohortMetrics(singleGameRows, 6);
  assert.equal(singleGameMetrics.roiClusters, 1);
  assert.equal(singleGameMetrics.roiStdErr, null);

  const twoGameRows = Array.from({length: 6}, (_, i) => ({
    selectionId: `tg-${i}`, gameId: i < 3 ? 'g-1' : 'g-2', playerId: `p-${i}`, resultStatus: 'won', profit: 1.0, odds: 2.0, modelProbability: 0.8,
  }));
  const twoGameMetrics = computeCohortMetrics(twoGameRows, 6);
  assert.equal(twoGameMetrics.roiClusters, 2);

  const fourGameRows = Array.from({length: 12}, (_, i) => ({
    selectionId: `fg-${i}`, gameId: `g-${(i % 4) + 1}`, playerId: `p-${i}`,
    resultStatus: i < 10 ? 'won' : 'lost', profit: i < 10 ? 1.2 : -1.0, odds: 2.2, modelProbability: 0.8,
  }));
  const fourGameMetrics = computeCohortMetrics(fourGameRows, 12);
  assert.equal(fourGameMetrics.roiClusters, 4);

  const zeroVarRows = Array.from({length: 8}, (_, i) => ({
    selectionId: `zv-${i}`, gameId: `g-${i + 1}`, playerId: `p-${i}`, resultStatus: 'won', profit: 1.0, odds: 2.0, modelProbability: 0.8,
  }));
  const zeroVarMetrics = computeCohortMetrics(zeroVarRows, 8);
  assert.equal(zeroVarMetrics.roiStdErr, 0);

  const multiGameRows = Array.from({length: 8}, (_, i) => ({
    selectionId: `mg-${i}`, gameId: `g-${i + 1}`, playerId: `p-${i}`,
    resultStatus: i < 7 ? 'won' : 'lost', profit: i < 7 ? 1.2 : -1.0, odds: 2.2, modelProbability: 0.8,
  }));
  const multiGameMetrics = computeCohortMetrics(multiGameRows, 8);
  assert.equal(multiGameMetrics.roiClusters, 8);
  assert.ok(multiGameMetrics.roiStdErr > 0);

  const mkEff = (key, baseline) => ({cohorts: {baseline, analystCritic: {}}, rejections: {}, byMarket: [{key, baseline}], byConfidenceBand: []});
  assert.equal(buildStrategyAnalysis(mkEff('rebounds', singleGameMetrics), {summary: {}}, {minSample: 5}).opportunities.length, 0);
  assert.equal(buildStrategyAnalysis(mkEff('rebounds', twoGameMetrics), {summary: {}}, {minSample: 5}).opportunities.length, 0);
  assert.equal(buildStrategyAnalysis(mkEff('rebounds', fourGameMetrics), {summary: {}}, {minSample: 5}).opportunities.length, 0);
  assert.equal(buildStrategyAnalysis(mkEff('rebounds', zeroVarMetrics), {summary: {}}, {minSample: 5}).opportunities.length, 0);
  const losingSingleGameRows = Array.from({length: 15}, (_, i) => ({
    selectionId: `lsg-${i}`, gameId: 'g-1', playerId: `p-${i}`, resultStatus: 'lost', profit: -1.0, odds: 2.0, modelProbability: 0.8,
  }));
  const losingSingleGameMetrics = computeCohortMetrics(losingSingleGameRows, 15);
  assert.equal(losingSingleGameMetrics.roiClusters, 1);
  const losingSingleGameReport = buildStrategyAnalysis(mkEff('points', losingSingleGameMetrics), {summary: {}}, {minSample: 15});
  assert.equal(losingSingleGameReport.risks.length, 0);
  assert.equal(losingSingleGameReport.findings.length, 0);

  const borderlineUnrounded = {
    ...multiGameMetrics,
    simulatedRoi: 0.05,
    simulatedRoiRaw: 0.04999,
    roiStdErr: 0.005,
    roiStdErrRaw: 0.005,
  };
  assert.equal(buildStrategyAnalysis(mkEff('rebounds', borderlineUnrounded), {summary: {}}, {minSample: 5}).opportunities.length, 0);

  const calOnly = buildStrategyAnalysis(mkEff('assists', {
    ...multiGameMetrics,
    simulatedRoi: 0.02,
    simulatedRoiRaw: 0.02,
    calibrationError: 0.18,
    calibrationErrorRaw: 0.18,
  }), {summary: {}}, {minSample: 5});
  assert.equal(calOnly.risks.length, 0);
  assert.equal(calOnly.findings.length, 0);
  assert.equal(calOnly.calibrationAlerts.length, 1);
  assert.equal(calOnly.calibrationAlerts[0].segment, 'assists');

  const passed = buildStrategyAnalysis(mkEff('rebounds', multiGameMetrics), {summary: {}}, {minSample: 5});
  assert.equal(passed.methodology.multipleTesting, 'holm-bonferroni');
  assert.equal(passed.opportunities.length, 1);
  assert.ok(passed.opportunities[0].adjustedPValue <= 0.05);
});

test('handleAiInsightsAction reports handled status for insightsSection including strategy', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-insights.js'), 'utf8');
  let loadedStrategy = false;
  let synced = false;
  const context = {
    document: {querySelectorAll: () => [], getElementById: () => null},
    $: () => null,
    el: () => null,
    state: {insightsSection: 'overview', sport: 'basketball'},
    renderAiInsights: () => {},
    loadAiEffectiveness: () => {},
    loadAiPostGame: () => {},
    loadAiStrategy: () => { loadedStrategy = true; },
    syncViewUrl: () => { synced = true; },
  };
  vm.runInNewContext(source, context);
  const handled = context.handleAiInsightsAction({insightsSection: 'strategy'});
  assert.equal(handled, true);
  assert.equal(context.state.insightsSection, 'strategy');
  assert.equal(loadedStrategy, true);
  assert.equal(synced, true);
  assert.equal(context.handleAiInsightsAction({}), false);
});
