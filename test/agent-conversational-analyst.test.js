'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {openDb} = require('../server/db');
const {createServer} = require('../server/index');
const {answerAnalystQuestion} = require('../server/agents/conversational-analyst');

function seedAnalystFixture(db) {
  db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
    ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
  db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
    ('p-w', 'basketball', 'Victor Wembanyama', '2026-12-01T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
    ('g-1', 'basketball', 'NBA', '2026/27', '2026-12-18T01:00:00.000Z', 'final', 't-h', 't-a', 'espn', '2026-12-18T04:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
    ('pr-1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', 'succeeded', '{}')`).run();
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json) VALUES
    ('pp-1', 'pr-1', 'g-1', 'p-w', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z', '{}', '{}', '{}', '{}')`).run();
  db.prepare(`INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, snapshot_json, created_at) VALUES
    ('s-1', 'k-1', 'pp-1', 'pr-1', 'g-1', 'p-w', 'stake', '2026-12-18T00:00:00.000Z', 'rebounds', 'over', 10.5, 1.9, 0.80, '{}', '2026-12-18T00:00:00.000Z')`).run();
  db.prepare(`INSERT INTO prediction_selection_results (selection_id, revision, status, profit, graded_at, payload_json) VALUES
    ('s-1', 1, 'won', 0.9, '2026-12-18T04:00:00.000Z', '{}')`).run();
  db.prepare(`INSERT INTO agent_runs (id, agent_name, agent_version, workflow_id, sport, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json) VALUES
    ('ar-1', 'prediction-critic', '1', NULL, 'basketball', '2026/27', '{}', 'h-1', 'completed', 'deterministic', 'rules', '2026-12-18T00:05:00.000Z', '2026-12-18T00:05:01.000Z', '{}')`).run();
  db.prepare(`INSERT INTO agent_decisions (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json, decision_version, decided_at, fingerprint) VALUES
    ('ad-1', 'ar-1', 's-1', 'supported', '["clean_pregame_signal"]', '[]', '[]', 1, '2026-12-18T00:05:01.000Z', 'fp-1')`).run();
}

test('answerAnalystQuestion grounds player, effectiveness, strategy, and overview answers in app.db', () => {
  const db = openDb(':memory:');
  try {
    seedAnalystFixture(db);
    const playerRes = answerAnalystQuestion(db, {question: 'Why was Victor Wembanyama supported?', sport: 'basketball', season: '2026/27'});
    assert.equal(playerRes.intent, 'player-lookup');
    assert.match(playerRes.answer, /Victor Wembanyama/);
    assert.match(playerRes.answer, /clean_pregame_signal/);
    assert.ok(playerRes.citations.length >= 1);

    const effRes = answerAnalystQuestion(db, {question: 'How are agents performing vs baseline ROI?', sport: 'basketball', season: '2026/27'});
    assert.equal(effRes.intent, 'effectiveness');
    assert.match(effRes.answer, /Baseline: 1 settled/);
    assert.match(effRes.answer, /90\.0% ROI/);

    const stratRes = answerAnalystQuestion(db, {question: 'What are the strategy opportunities and risks?', sport: 'basketball', season: '2026/27'});
    assert.equal(stratRes.intent, 'strategy');
    assert.match(stratRes.answer, /Strategy research/);

    const postgamePlayerRes = answerAnalystQuestion(db, {question: 'Why did Victor Wembanyama miss post-game?', sport: 'basketball', season: '2026/27'});
    assert.equal(postgamePlayerRes.intent, 'postgame');
    assert.match(postgamePlayerRes.answer, /Post-game intelligence/);
    assert.doesNotMatch(postgamePlayerRes.answer, /[\u2013\u2014\u00b7|]/);

    // Model-improvement intent must not be shadowed by generic "miss"/"missed" keyword (#63)
    const modelMissRes = answerAnalystQuestion(db, {question: 'Why did the model miss these projections?', sport: 'basketball', season: '2026/27'});
    assert.equal(modelMissRes.intent, 'model-improvement');

    // Post-cutoff injury must NOT leak into an earlier selection's context.
    db.prepare(`INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, canonical_player_id, player_name, canonical_team_id, team_name, reported_status, availability_status, detail, observed_at, payload_json) VALUES
      ('basketball', 'NBA', '2026/27', 'espn', 'pi-1', 'ep-1', 'p-w', 'Victor Wembanyama', 't-h', 'Home', 'probable', 'available', 'calf tightness', '2026-12-17T23:00:00.000Z', '{}'),
      ('basketball', 'NBA', '2026/27', 'espn', 'pi-2', 'ep-1', 'p-w', 'Victor Wembanyama', 't-h', 'Home', 'out', 'out', 'late scratch', '2026-12-18T02:00:00.000Z', '{}')`).run();
    const bounded = answerAnalystQuestion(db, {question: 'Why was Victor Wembanyama supported?', sport: 'basketball', season: '2026/27'});
    assert.match(bounded.answer, /Pre-cutoff injury \(2026-12-17T23:00:00.000Z\): available/);
    assert.doesNotMatch(bounded.answer, /late scratch/);
    assert.doesNotMatch(bounded.answer, /[\u2013\u2014\u00b7|]/);
  } finally {
    db.close();
  }
});

test('POST /api/agents/chat validates method, body, sport, and returns grounded answers', async () => {
  const db = openDb(':memory:');
  seedAnalystFixture(db);
  const server = createServer({db, env: {}});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const getRes = await fetch(`${base}/api/agents/chat`);
    assert.equal(getRes.status, 405);

    const badQ = await fetch(`${base}/api/agents/chat`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'basketball', season: '2026/27', question: '   '}),
    });
    assert.equal(badQ.status, 400);

    const badSport = await fetch(`${base}/api/agents/chat`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'football', season: '2026/27', question: 'How are agents performing?'}),
    });
    assert.equal(badSport.status, 400);

    const ok = await fetch(`${base}/api/agents/chat`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'basketball', season: '2026/27', question: 'What is our readiness and overview?'}),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.intent, 'readiness');
    assert.match(body.answer, /Data readiness:/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('ai-analyst UI handles prompts, abort/concurrency, cross-sport guard, and clear action', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/app/ai-analyst.js'), 'utf8');
  const pending = [];
  const context = {
    AbortController,
    document: {getElementById: () => ({value: 'How are agents performing?'})},
    state: {
      sport: 'basketball',
      insightsSection: 'analyst',
      aiAnalyst: {messages: [], season: null, loading: false, error: null},
      aiAnalystRequestToken: 0,
      aiAnalystAbortController: null,
    },
    seasonFor: () => '2026/27',
    esc: s => String(s),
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
  assert.equal(context.handleAiAnalystAction({analystSend: '1'}), true);
  assert.equal(context.state.aiAnalyst.loading, true);
  assert.equal(context.handleAiAnalystAction({analystPrompt: 'What are the top strategy opportunities and risks?'}), true);
  assert.equal(pending.length, 2);
  pending[1].resolve({ok: true, status: 200, json: async () => ({answer: 'Strategy answer', citations: [{label: 'Strategy', detail: 'live-preview'}], intent: 'strategy', generatedAt: '2026-12-18T00:00:00.000Z'})});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(context.state.aiAnalyst.loading, false);
  assert.equal(context.state.aiAnalyst.messages.at(-1).text, 'Strategy answer');
  assert.match(context.renderAnalystSection(), /Strategy answer/);

  assert.equal(context.handleAiAnalystAction({analystClear: '1'}), true);
  assert.equal(context.state.aiAnalyst.messages.length, 0);
  assert.equal(context.handleAiAnalystAction({}), false);

  context.state.sport = 'football';
  assert.match(context.renderAnalystSection(), /supports basketball only/i);
});
