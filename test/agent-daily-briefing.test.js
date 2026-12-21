'use strict';

const test = require('node:test');
const {mock} = test;
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {buildDailyBriefing, getDailyBriefingReport, runDailyBriefingAgent} = require('../server/agents/daily-briefing');
const {answerAnalystQuestion} = require('../server/agents/conversational-analyst');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

function seedBriefingContext(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('t1', 'basketball', 'NBA', 'Team One', 1), ('t2', 'basketball', 'NBA', 'Team Two', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('p1', 'basketball', 'Briefing Star', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-19T01:00:00.000Z', 'scheduled', 't1', 't2', 'fixture', '2026-12-18T10:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', 'succeeded', '{}');
    INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
      VALUES ('failed-run-1', 'nba-research', '1', 'basketball', '2026/27', '{}', 'h-fail', 'failed', 'deterministic', 'rules', '2026-12-18T09:30:00.000Z', '2026-12-18T09:30:00.000Z', '{}');
    INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, canonical_player_id, player_name, canonical_team_id, team_name, reported_status, availability_status, detail, observed_at, source_url, payload_json)
      VALUES ('basketball', 'NBA', '2026/27', 'espn', 'e1', 'ep1', 'p1', 'Briefing Star', 't1', 'Team One', 'questionable', 'questionable', 'ankle', '2026-12-18T09:40:00.000Z', 'https://espn.test/1', '{}');
  `);
}

test('buildDailyBriefing synthesizes readiness, pre-cutoff injuries, action items, and markdown', () => {
  const db = openDb(':memory:');
  try {
    seedBriefingContext(db);
    const briefing = buildDailyBriefing(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
    });
    assert.equal(briefing.date, '2026-12-18');
    assert.equal(briefing.sections.readiness.failed, 1);
    assert.equal(briefing.sections.injuries.count, 1);
    assert.equal(briefing.sections.injuries.items[0].status, 'questionable');
    assert.ok(briefing.actionItems.some(a => a.priority === 'high' && a.category === 'System Health'));
    assert.ok(briefing.markdown.includes('# Daily Intelligence Briefing (2026-12-18'));
  } finally {
    db.close();
  }
});

test('the briefing and the chat analyst call unproven model candidates no bet', () => {
  mock.timers.enable({apis: ['Date'], now: new Date('2026-12-18T10:30:00.000Z')});
  const db = openDb(':memory:');
  try {
    seedBriefingContext(db);
    db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('pp1', 'run1', 'g1', 'p1', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', ?, '{}', '{}', '{}')`).run(JSON.stringify({
      recommendedMarkets: [{market: 'points', side: 'over', line: 20.5, odds: 1.9, modelProbability: 0.8, edge: 0.3, expectedValue: 0.52}],
      markets: {points: {provider: 'stake', capturedAt: '2026-12-18T08:30:00.000Z', line: 20.5, over: {odds: 1.9}, under: {odds: 1.9}}},
    }));
    const briefing = buildDailyBriefing(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:00:00.000Z'});
    assert.match(briefing.headline, /^No bet from 1 model candidate,/);
    assert.equal(briefing.sections.slateEdges.approvedCount, 0);
    assert.ok(!briefing.actionItems.some(item => item.category === 'Approved Bet'));
    assert.match(briefing.markdown, /Model Candidates \(No Bet\)/);
    for (const question of ['Are there any approved bets right now?', 'What are the best picks right now?']) {
      const reply = answerAnalystQuestion(db, {question, sport: 'basketball', season: '2026/27'});
      assert.equal(reply.intent, 'edges');
      assert.match(reply.answer, /^No bet/);
      assert.match(reply.answer, /model 80\.0%, bookmaker 50\.0%, EV after market check -5\.0%/);
    }
  } finally {
    db.close();
    mock.timers.reset();
  }
});

test('buildDailyBriefing supports football shared health and availability sections', () => {
  const db = openDb(':memory:');
  const briefing = buildDailyBriefing(db, {sport: 'football', season: '2026/27', now: '2026-12-18T10:00:00.000Z'});
  assert.equal(briefing.sport, 'football');
  assert.ok(briefing.sections.readiness);
  assert.ok(briefing.sections.injuries);
  db.close();
});

test('runDailyBriefingAgent persists idempotent run, enforces cutoff, and serves report + chat', () => {
  // The report and chat paths read the wall clock. Pin it to the fixture day so the test does not depend on today's date.
  mock.timers.enable({apis: ['Date'], now: new Date('2026-12-18T10:30:00.000Z')});
  const db = openDb(':memory:');
  try {
    seedBriefingContext(db);
    assert.throws(
      () => runDailyBriefingAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T08:00:00.000Z'}),
      /now cannot precede the latest prediction or agent data timestamp/,
    );
    assert.throws(
      () => buildDailyBriefing(db, {sport: 'basketball', season: '2026/27', now: '2099-01-01T00:00:00.000Z'}),
      /now cannot be in the future/,
    );

    const first = runDailyBriefingAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:00:00.000Z'});
    assert.equal(first.status, 'completed');
    assert.equal(first.idempotent, false);

    const second = runDailyBriefingAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:05:00.000Z'});
    assert.equal(second.idempotent, true);
    assert.equal(second.id, first.id);

    const report = getDailyBriefingReport(db, {sport: 'basketball', season: '2026/27'});
    assert.equal(report.source, 'latest-run');
    assert.equal(report.runId, first.id);

    const chat = answerAnalystQuestion(db, {
      question: "Give me today's daily briefing",
      sport: 'basketball',
      season: '2026/27',
    });
    assert.equal(chat.intent, 'daily-briefing');
    assert.ok(chat.answer.includes('Daily briefing (latest-run'));
    assert.ok(chat.citations.some(c => c.label === 'Daily briefing'));
  } finally {
    db.close();
    mock.timers.reset();
  }
});

test('GET and POST /api/agents/briefing validate params and return briefing', async () => {
  const db = openDb(':memory:');
  try {
    const callRoute = async ({method = 'GET', urlString, body = null}) => {
      let statusCode = null;
      let payload = null;
      await handleAgentInsightsRequest({
        db,
        url: new URL(urlString, 'http://localhost:3000'),
        req: {method},
        readJsonBody: async () => body,
        send: (code, resBody) => {
          statusCode = code;
          payload = resBody;
        },
      });
      return {statusCode, payload};
    };

    const badGet = await callRoute({method: 'GET', urlString: '/api/agents/briefing?minSample=5'});
    assert.equal(badGet.statusCode, 400);

    const futurePost = await callRoute({
      method: 'POST',
      urlString: '/api/agents/briefing',
      body: {sport: 'basketball', season: '2026/27', now: '2099-01-01T00:00:00.000Z'},
    });
    assert.equal(futurePost.statusCode, 400);

    const okGet = await callRoute({method: 'GET', urlString: '/api/agents/briefing?sport=basketball&season=2026%2F27'});
    assert.equal(okGet.statusCode, 200);
    assert.equal(okGet.payload.sport, 'basketball');
    assert.ok(typeof okGet.payload.markdown === 'string');

    const okPost = await callRoute({
      method: 'POST',
      urlString: '/api/agents/briefing',
      body: {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:00:00.000Z'},
    });
    assert.equal(okPost.statusCode, 200);
    assert.equal(okPost.payload.status, 'completed');
  } finally {
    db.close();
  }
});
