'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const {getAgentEffectiveness} = require('../server/agent-effectiveness');

function seedEffectivenessFixture(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at)
    VALUES ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-17T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-17T04:00:00.000Z'),
    ('g-2', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
    ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z', 'succeeded', '{}'),
    ('pr-2', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at) VALUES
    ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z', '{}', '{}', '{}', '{}', '{"minutes":34}', '2026-12-17T04:00:00.000Z'),
    ('pp-2', 'pr-2', 'g-2', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}', '{"minutes":20}', '2026-12-18T04:00:00.000Z')`).run();

  // Four pregame selections across two games + one post-cutoff selection that must be excluded.
  db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at) VALUES
    ('s-1', 'k-1', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-17T00:00:00.000Z', 'points', 'over', 19.5, 2.0, 0.80, '{}', '2026-12-17T00:00:00.000Z'),
    ('s-2', 'k-2', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-17T00:00:00.000Z', 'rebounds', 'over', 6.5, 2.0, 0.72, '{}', '2026-12-17T00:00:00.000Z'),
    ('s-3', 'k-3', 'pp-2', 'pr-2', 'g-2', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'rebounds', 'over', 7.5, 2.0, 0.65, '{}', '2026-12-18T00:00:00.000Z'),
    ('s-4', 'k-4', 'pp-2', 'pr-2', 'g-2', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'assists', 'over', 4.5, 2.0, 0.45, '{}', '2026-12-18T00:00:00.000Z'),
    ('s-late-create', 'k-lc', 'pp-2', 'pr-2', 'g-2', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'points', 'over', 14.5, 2.0, 0.85, '{}', '2026-12-18T00:15:00.000Z'),
    ('s-late-quote', 'k-lq', 'pp-2', 'pr-2', 'g-2', 'p-1', 'stake', '2026-12-18T00:30:00.000Z', 'points', 'over', 15.5, 2.0, 0.85, '{}', '2026-12-18T00:30:00.000Z')`).run();

  db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, profit, graded_at, payload_json) VALUES
    ('s-1', 1, 'won', 1.0, '2026-12-17T04:00:00.000Z', '{}'),
    ('s-2', 1, 'lost', -1.0, '2026-12-17T04:00:00.000Z', '{}'),
    ('s-3', 1, 'lost', -1.0, '2026-12-18T04:00:00.000Z', '{}'),
    ('s-4', 1, 'won', 1.0, '2026-12-18T04:00:00.000Z', '{}'),
    ('s-late-create', 1, 'lost', -1.0, '2026-12-18T04:00:00.000Z', '{}'),
    ('s-late-quote', 1, 'lost', -1.0, '2026-12-18T04:00:00.000Z', '{}')`).run();

  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at, completed_at, result_json) VALUES
    ('ar-ana-1', 'prediction-analyst', '1', 'basketball', '2026/27', '{}', 'h-a1', 'completed', '2026-12-17T00:10:00.000Z', '2026-12-17T00:10:01.000Z', '{}'),
    ('ar-cri-1', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-c1', 'completed', '2026-12-17T00:20:00.000Z', '2026-12-17T00:20:01.000Z', '{}'),
    ('ar-ana-2', 'prediction-analyst', '1', 'basketball', '2026/27', '{}', 'h-a2', 'completed', '2026-12-18T00:10:00.000Z', '2026-12-18T00:10:01.000Z', '{}'),
    ('ar-cri-2', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-c2', 'completed', '2026-12-18T00:20:00.000Z', '2026-12-18T00:20:01.000Z', '{}'),
    ('ar-post', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-post', 'completed', '2026-12-18T05:00:00.000Z', '2026-12-18T05:00:01.000Z', '{}'),
    ('ar-res', 'nba-research', '1', 'basketball', '2026/27', '{}', 'h-r', 'completed', '2026-12-17T00:05:00.000Z', '2026-12-17T00:05:01.000Z', '{}'),
    ('ar-min-late-finish', 'playing-minutes', '1', 'basketball', '2026/27', '{}', 'h-mlf', 'completed', '2026-12-17T00:40:00.000Z', '2026-12-17T02:00:00.000Z', ?),
    ('ar-min-post', 'playing-minutes', '1', 'basketball', '2026/27', '{}', 'h-mp', 'completed', '2026-12-17T05:00:00.000Z', '2026-12-17T05:00:01.000Z', ?),
    ('ar-min', 'playing-minutes', '1', 'basketball', '2026/27', '{}', 'h-m', 'completed', '2026-12-17T00:05:00.000Z', '2026-12-17T00:06:00.000Z', ?)`)
    .run(JSON.stringify({assessments: [
      {predictionId: 'pp-1', baselineMinutes: 30, revisedMinutes: 34},
    ]}), JSON.stringify({assessments: [
      {predictionId: 'pp-1', baselineMinutes: 30, revisedMinutes: 34},
    ]}), JSON.stringify({assessments: [
      {predictionId: 'pp-1', baselineMinutes: 30, revisedMinutes: 33},
      {predictionId: 'pp-2', baselineMinutes: 28, revisedMinutes: 22},
    ]}));

  // s-1: analyst supported, critic supported (won)
  // s-2: analyst supported, critic uncertain (downgraded, lost)
  // s-3: analyst unsupported, critic unsupported (rejected loss; post-tipoff critic flip to supported must be ignored)
  // s-4: analyst unsupported, critic unsupported (rejected win)
  db.prepare(`INSERT INTO agent_decisions (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json, decision_version, decided_at, fingerprint) VALUES
    ('d-1a', 'ar-ana-1', 's-1', 'supported', '[]', '[]', '[]', '1', '2026-12-17T00:10:00.000Z', 'f1a'),
    ('d-1c', 'ar-cri-1', 's-1', 'supported', '[]', '[]', '[]', '1', '2026-12-17T00:20:00.000Z', 'f1c'),
    ('d-2a', 'ar-ana-1', 's-2', 'supported', '[]', '[]', '[]', '1', '2026-12-17T00:10:00.000Z', 'f2a'),
    ('d-2c', 'ar-cri-1', 's-2', 'uncertain', '["FRAGILE_HIT_MARGIN"]', '[]', '[]', '1', '2026-12-17T00:20:00.000Z', 'f2c'),
    ('d-3a', 'ar-ana-2', 's-3', 'unsupported', '[]', '[]', '[]', '1', '2026-12-18T00:10:00.000Z', 'f3a'),
    ('d-3c', 'ar-cri-2', 's-3', 'unsupported', '[]', '[]', '[]', '1', '2026-12-18T00:20:00.000Z', 'f3c'),
    ('d-3p', 'ar-post', 's-3', 'supported', '[]', '[]', '[]', '1', '2026-12-18T05:00:00.000Z', 'f3p'),
    ('d-4a', 'ar-ana-2', 's-4', 'unsupported', '[]', '[]', '[]', '1', '2026-12-18T00:10:00.000Z', 'f4a'),
    ('d-4c', 'ar-cri-2', 's-4', 'unsupported', '[]', '[]', '[]', '1', '2026-12-18T00:20:00.000Z', 'f4c')`).run();

  db.prepare(`INSERT INTO agent_findings (id, agent_run_id, game_id, player_id, finding_type, severity, summary, evidence_ids_json, recommendation, status, fingerprint, created_at, updated_at)
    VALUES ('fn-1', 'ar-res', 'g-1', 'p-1', 'PLAYER_QUESTIONABLE', 'medium', 'Minutes watch', '[]', 'review', 'open', 'fp-fn1', '2026-12-17T00:05:00.000Z', '2026-12-17T00:05:00.000Z')`).run();
}

test('getAgentEffectiveness computes baseline vs analyst vs analyst+critic cohorts and breakdowns', () => {
  const db = openDb(':memory:');
  try {
    seedEffectivenessFixture(db);
    const report = getAgentEffectiveness(db, {sport: 'basketball', season: '2026/27'});

    // Baseline: 4 pregame selections (s-late-quote excluded), 2 wins / 2 losses -> 50% accuracy, 0 ROI, drawdown 2u
    assert.equal(report.cohorts.baseline.totalSelections, 4);
    assert.equal(report.cohorts.baseline.settledSelections, 4);
    assert.equal(report.cohorts.baseline.accuracy, 0.5);
    assert.equal(report.cohorts.baseline.simulatedRoi, 0);
    assert.equal(report.cohorts.baseline.maxDrawdown, 2);
    assert.equal(report.cohorts.baseline.selectionCoverage, 1);
    assert.ok(report.cohorts.baseline.brierScore !== null);
    assert.ok(report.cohorts.baseline.calibrationError !== null);

    // Analyst: s-1 (won), s-2 (lost) -> 50% acc, 0 ROI, 50% coverage
    assert.equal(report.cohorts.analyst.totalSelections, 2);
    assert.equal(report.cohorts.analyst.accuracy, 0.5);
    assert.equal(report.cohorts.analyst.selectionCoverage, 0.5);

    // Analyst + Critic: s-1 only (won) -> 100% acc, +100% ROI, 0 drawdown, 25% coverage
    assert.equal(report.cohorts.analystCritic.totalSelections, 1);
    assert.equal(report.cohorts.analystCritic.wins, 1);
    assert.equal(report.cohorts.analystCritic.accuracy, 1);
    assert.equal(report.cohorts.analystCritic.simulatedRoi, 1);
    assert.equal(report.cohorts.analystCritic.maxDrawdown, 0);
    assert.equal(report.cohorts.analystCritic.selectionCoverage, 0.25);

    // Rejections & downgrades
    assert.equal(report.rejections.totalRejected, 2);
    assert.equal(report.rejections.losingCorrectlyRejected, 1);
    assert.equal(report.rejections.winningIncorrectlyRejected, 1);
    assert.equal(report.rejections.rejectionPrecision, 0.5);
    assert.equal(report.downgraded.totalSelections, 1);
    assert.equal(report.downgraded.losses, 1);

    // Research impact (g-1 has fn-1 -> s-1 and s-2)
    assert.equal(report.researchImpact.totalSelections, 2);

    // Playing-time MAE improvement:
    // pp-1: actual 34, base 30 (err 4), rev 33 (err 1)
    // pp-2: actual 20, base 28 (err 8), rev 22 (err 2) -> base MAE = 6.0, rev MAE = 1.5, improvement = 4.5
    assert.equal(report.playingTime.settledCount, 2);
    assert.equal(report.playingTime.baselineMae, 6);
    assert.equal(report.playingTime.revisedMae, 1.5);
    assert.equal(report.playingTime.maeImprovement, 4.5);

    // Breakdowns
    assert.ok(report.byMarket.some(m => m.key === 'rebounds' && m.baseline.totalSelections === 2));
    assert.ok(report.byConfidenceBand.some(b => b.key === '80%+' && b.analystCritic.wins === 1));
    assert.ok(report.byConfidenceBand.some(b => b.key === '<50%' && b.baseline.totalSelections === 1));
  } finally {
    db.close();
  }
});

test('GET /api/agents/effectiveness exposes effectiveness report and validates params', async () => {
  const db = openDb(':memory:');
  seedEffectivenessFixture(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/agents/effectiveness?sport=basketball&season=2026%2F27`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.cohorts.baseline.totalSelections, 4);
    assert.equal(body.cohorts.analystCritic.accuracy, 1);

    const football = await fetch(`${base}/api/agents/effectiveness?sport=football&season=2026%2F27`);
    assert.equal(football.status, 200);
    const bad = await fetch(`${base}/api/agents/effectiveness?sport=cricket`);
    assert.equal(bad.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('getAgentEffectiveness scopes player-specific findings to the matching player within a game', () => {
  const db = openDb(':memory:');
  try {
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z'),
      ('p-2', 'basketball', 'Player Two', '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-17T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-17T04:00:00.000Z')`).run();
    db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z', 'succeeded', '{}')`).run();
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
      ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z', '{}', '{}', '{}', '{}'),
      ('pp-2', 'pr-1', 'g-1', 'p-2', '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
    db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, snapshot_json, created_at) VALUES
      ('s-p1', 'k-p1', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-17T00:00:00.000Z', 'points', 'over', 19.5, 2.0, '{}', '2026-12-17T00:00:00.000Z'),
      ('s-p2', 'k-p2', 'pp-2', 'pr-1', 'g-1', 'p-2', 'stake', '2026-12-17T00:00:00.000Z', 'points', 'over', 14.5, 2.0, '{}', '2026-12-17T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at)
      VALUES ('ar-res', 'nba-research', '1', 'basketball', '2026/27', '{}', 'h-r', 'completed', '2026-12-17T00:05:00.000Z')`).run();
    db.prepare(`INSERT INTO agent_findings (id, agent_run_id, game_id, player_id, finding_type, severity, summary, evidence_ids_json, recommendation, status, fingerprint, created_at, updated_at)
      VALUES ('fn-p1', 'ar-res', 'g-1', 'p-1', 'PLAYER_QUESTIONABLE', 'medium', 'P1 questionable', '[]', 'review', 'open', 'fp-p1', '2026-12-17T00:05:00.000Z', '2026-12-17T00:05:00.000Z')`).run();

    const report = getAgentEffectiveness(db, {sport: 'basketball', season: '2026/27'});
    assert.equal(report.cohorts.baseline.totalSelections, 2);
    assert.equal(report.researchImpact.totalSelections, 1);
  } finally {
    db.close();
  }
});

test('loadAiEffectiveness keeps newer request loading when an older aborted request rejects', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-insights.js'), 'utf8');
  const pending = [];
  const context = {
    AbortController,
    state: {
      sport: 'basketball',
      insightsSection: 'performance',
      aiInsights: {data: null, season: null, loading: false, error: null},
      aiEffectiveness: {data: null, season: null, loading: false, error: null},
      aiInsightsRequestToken: 0,
      aiInsightsAbortController: null,
      aiEffectivenessRequestToken: 0,
      aiEffectivenessAbortController: null,
    },
    seasonFor: () => '2026/27',
    $: () => null,
    document: {querySelectorAll: () => []},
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
  const first = context.loadAiEffectiveness();
  const second = context.loadAiEffectiveness({force: true});
  await first;
  assert.equal(context.state.aiEffectiveness.loading, true);
  pending[1].resolve({ok: true, status: 200, json: async () => ({cohorts: {}})});
  await second;
  assert.equal(context.state.aiEffectiveness.loading, false);
  assert.deepEqual(context.state.aiEffectiveness.data, {cohorts: {}});
});
