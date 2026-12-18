'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const {getSelectionDecisionHistory, explainCode} = require('../server/agent-selection-history');

function seedHistoryFixture(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('p-1', 'basketball', 'Player One', '2026-12-01T00:00:00.000Z'),
    ('p-2', 'basketball', 'Player Two', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
    ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}'),
    ('pr-fb', 'football', 'EPL', '2026', 'poisson', '1', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
    ('pp-1', 'pr-1', 'g-1', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}'),
    ('pp-fb', 'pr-fb', 'g-1', 'p-1', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
  db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at) VALUES
    ('sel-1', 'sk-1', 'pp-1', 'pr-1', 'g-1', 'p-1', 'stake', '2026-12-18T00:00:00.000Z', 'rebounds', 'over', 6.5, 1.95, 0.72, 0.20, 0.40, '{}', '2026-12-18T00:00:00.000Z'),
    ('sel-fb', 'sk-fb', 'pp-fb', 'pr-fb', 'g-1', 'p-1', 'sportybet', '2026-12-18T00:00:00.000Z', 'goals', 'over', 0.5, 2.50, 0.50, 0.10, 0.25, '{}', '2026-12-18T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, actual_value, profit, graded_at, payload_json) VALUES
    ('sel-1', 1, 'won', 8, 0.95, '2026-12-18T04:00:00.000Z', '{}')`).run();

  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, started_at) VALUES
    ('ar-ana', 'prediction-analyst', '1', 'basketball', '2026/27', '{}', 'h-ana', 'completed', '2026-12-18T00:10:00.000Z'),
    ('ar-cri', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-cri', 'completed', '2026-12-18T00:20:00.000Z'),
    ('ar-post', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h-post', 'completed', '2026-12-18T05:00:00.000Z'),
    ('ar-res', 'nba-research', '1', 'basketball', '2026/27', '{}', 'h-res', 'completed', '2026-12-18T00:05:00.000Z')`).run();

  db.prepare(`INSERT INTO agent_decisions (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json, decision_version, supersedes_id, decided_at, fingerprint) VALUES
    ('d-1', 'ar-ana', 'sel-1', 'supported', '["POSITIVE_MODEL_EDGE"]', '["MODEL_PROBABILITY_HIGH","POSITIVE_MODEL_EDGE"]', '[]', '1', NULL, '2026-12-18T00:10:00.000Z', 'fp-1'),
    ('d-2', 'ar-cri', 'sel-1', 'uncertain', '["FRAGILE_HIT_MARGIN"]', '["RECENT_HIT_RATE_SUPPORT"]', '["FRAGILE_HIT_MARGIN"]', '1', 'd-1', '2026-12-18T00:20:00.000Z', 'fp-2'),
    ('d-3', 'ar-post', 'sel-1', 'supported', '["CUSTOM_POST_NOTE"]', '[]', '[]', '1', 'd-2', '2026-12-18T05:00:00.000Z', 'fp-3')`).run();

  db.prepare(`INSERT INTO agent_findings (id, agent_run_id, game_id, player_id, finding_type, severity, summary, evidence_ids_json, recommendation, status, fingerprint, created_at, updated_at) VALUES
    ('f-p1', 'ar-res', 'g-1', 'p-1', 'PLAYER_QUESTIONABLE', 'medium', 'Player One questionable', '[]', 'review', 'open', 'fp-f1', '2026-12-17T23:55:00.000Z', '2026-12-17T23:55:00.000Z'),
    ('f-p2', 'ar-res', 'g-1', 'p-2', 'PLAYER_OUT', 'high', 'Player Two out', '[]', 'review', 'open', 'fp-f2', '2026-12-17T23:55:00.000Z', '2026-12-17T23:55:00.000Z'),
    ('f-late', 'ar-res', 'g-1', 'p-1', 'POST_CUTOFF', 'low', 'Post-cutoff finding', '[]', 'none', 'open', 'fp-f3', '2026-12-18T00:05:00.000Z', '2026-12-18T00:05:00.000Z')`).run();
}

test('getSelectionDecisionHistory returns full timeline, explanations, and scoped findings', () => {
  const db = openDb(':memory:');
  try {
    seedHistoryFixture(db);
    const history = getSelectionDecisionHistory(db, {selectionId: 'sel-1'});
    assert.equal(history.selection.playerName, 'Player One');
    assert.equal(history.selection.resultStatus, 'won');
    assert.equal(history.summary.decisionCount, 3);
    assert.equal(history.summary.analystDecision, 'supported');
    assert.equal(history.summary.criticDecision, 'uncertain');
    assert.equal(history.summary.latestPregameDecision, 'uncertain');
    assert.equal(history.summary.hasPostTipoffDecision, true);
    assert.equal(history.decisions[1].supersedesId, 'd-1');
    assert.equal(history.decisions[1].isPregame, true);
    assert.equal(history.decisions[2].isPregame, false);
    assert.match(history.decisions[1].explanations[0].text, /within 1 unit/i);
    assert.equal(explainCode('CUSTOM_UNKNOWN_CODE').text, 'Custom unknown code.');
    assert.equal(history.findings.length, 1);
    assert.equal(history.findings[0].id, 'f-p1');
  } finally {
    db.close();
  }
});

test('GET /api/agents/selection-history validates params and returns 200/400/404', async () => {
  const db = openDb(':memory:');
  seedHistoryFixture(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = await fetch(`${base}/api/agents/selection-history?selectionId=sel-1`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.decisions.length, 3);

    const bad = await fetch(`${base}/api/agents/selection-history`);
    assert.equal(bad.status, 400);

    const missing = await fetch(`${base}/api/agents/selection-history?selectionId=unknown-sel`);
    assert.equal(missing.status, 404);

    const nonBasketballSport = await fetch(`${base}/api/agents/selection-history?sport=football&selectionId=sel-fb`);
    assert.equal(nonBasketballSport.status, 400);

    const nonBasketballSelection = await fetch(`${base}/api/agents/selection-history?selectionId=sel-fb`);
    assert.equal(nonBasketballSelection.status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('loadAiSelectionHistory preserves newer request loading state when an older request aborts', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-insights.js'), 'utf8');
  const pending = [];
  const context = {
    AbortController,
    state: {
      sport: 'basketball',
      insightsSection: 'predictions',
      aiInsights: {data: null, season: null, loading: false, error: null},
      aiEffectiveness: {data: null, season: null, loading: false, error: null},
      aiSelectionHistory: {selectionId: null, data: null, loading: false, error: null},
      aiInsightsRequestToken: 0,
      aiInsightsAbortController: null,
      aiEffectivenessRequestToken: 0,
      aiEffectivenessAbortController: null,
      aiSelectionHistoryRequestToken: 0,
      aiSelectionHistoryAbortController: null,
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
  const first = context.loadAiSelectionHistory('sel-1');
  const second = context.loadAiSelectionHistory('sel-2');
  await first;
  assert.equal(context.state.aiSelectionHistory.loading, true);
  assert.equal(context.state.aiSelectionHistory.selectionId, 'sel-2');
  pending[1].resolve({ok: true, status: 200, json: async () => ({selection: {selectionId: 'sel-2'}, decisions: [], findings: []})});
  await second;
  assert.equal(context.state.aiSelectionHistory.loading, false);
  assert.equal(context.state.aiSelectionHistory.data.selection.selectionId, 'sel-2');
});
