'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {putAvailabilityEvidence} = require('../server/prediction-queries');
const ticketAnalysis = require('../server/agents/ticket-analysis');
const {approveAll} = require('./fixtures/approve-all');

const {answerAnalystQuestion} = require('../server/agents/conversational-analyst');
const {handleAgentInsightsRequest} = require('../server/agent-insights-route');

const {getTicketAnalysisReport, runTicketAnalysisAgent} = ticketAnalysis;
// Critic, availability, and provenance checks run on legs the pick gate has already approved.
const analyzeTicket = (db, options) => ticketAnalysis.analyzeTicket(db, {evaluatePick: approveAll, ...options});

function seedTicketContext(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('t1', 'basketball', 'NBA', 'Team One', 1), ('t2', 'basketball', 'NBA', 'Team Two', 1);
    INSERT INTO canonical_players (id, sport, display_name, created_at)
      VALUES ('p1', 'basketball', 'Critic Rejected', '2026-12-01T00:00:00.000Z'),
             ('p2', 'basketball', 'Out Player', '2026-12-01T00:00:00.000Z'),
             ('p3', 'basketball', 'Clean Player', '2026-12-01T00:00:00.000Z'),
             ('p4', 'basketball', 'Fourth Player', '2026-12-01T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g1', 'basketball', 'NBA', '2026/27', '2026-12-19T01:00:00.000Z', 'scheduled', 't1', 't2', 'fixture', '2026-12-18T10:00:00.000Z'),
             ('g2', 'basketball', 'NBA', '2026/27', '2026-12-19T02:00:00.000Z', 'scheduled', 't2', 't1', 'fixture', '2026-12-18T10:00:00.000Z');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run1', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('pp1', 'run1', 'g1', 'p1', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', '{}', '{}', '{}', '{}'),
             ('pp2', 'run1', 'g1', 'p2', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', '{}', '{}', '{}', '{}'),
             ('pp3', 'run1', 'g1', 'p3', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', '{}', '{}', '{}', '{}'),
             ('pp4', 'run1', 'g2', 'p4', '2026-12-18T09:00:00.000Z', '2026-12-18T09:00:00.000Z', '{}', '{}', '{}', '{}');
    INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at)
      VALUES ('sel1', 'g1:p1:threes:over:1.5', 'pp1', 'run1', 'g1', 'p1', 'stake', '2026-12-18T09:00:00.000Z', 'threes', 'over', 1.5, 2.0, 0.65, 0.15, 0.30, '{}', '2026-12-18T09:00:00.000Z'),
             ('sel1-alt', 'g1:p1:threes:over:2.5', 'pp1', 'run1', 'g1', 'p1', 'stake', '2026-12-18T09:00:00.000Z', 'threes', 'over', 2.5, 2.5, 0.60, 0.15, 0.50, '{}', '2026-12-18T09:00:00.000Z'),
             ('sel2', 'g1:p2:rebounds:over:6.5', 'pp2', 'run1', 'g1', 'p2', 'stake', '2026-12-18T09:00:00.000Z', 'rebounds', 'over', 6.5, 1.9, 0.64, 0.11, 0.21, '{}', '2026-12-18T09:00:00.000Z'),
             ('sel3', 'g1:p3:pra:over:22.5', 'pp3', 'run1', 'g1', 'p3', 'stake', '2026-12-18T09:00:00.000Z', 'pra', 'over', 22.5, 1.85, 0.66, 0.12, 0.22, '{}', '2026-12-18T09:00:00.000Z'),
             ('sel4', 'g2:p4:assists:over:4.5', 'pp4', 'run1', 'g2', 'p4', 'stake', '2026-12-18T09:00:00.000Z', 'assists', 'over', 4.5, 1.95, 0.62, 0.10, 0.20, '{}', '2026-12-18T09:00:00.000Z');
    INSERT INTO agent_runs (id, agent_name, agent_version, sport, season, scope_json, input_hash, status, provider, model, started_at, completed_at, result_json)
      VALUES ('critic-run-1', 'prediction-critic', '1', 'basketball', '2026/27', '{}', 'h1', 'completed', 'deterministic', 'rules', '2026-12-18T09:30:00.000Z', '2026-12-18T09:30:00.000Z', '{}');
    INSERT INTO agent_decisions (id, agent_run_id, selection_id, decision, reason_codes_json, supporting_evidence_json, opposing_evidence_json, decision_version, decided_at, fingerprint)
      VALUES ('dec1', 'critic-run-1', 'sel1', 'unsupported', '["LOW_CONFIDENCE"]', '[]', '[]', '1', '2026-12-18T09:30:00.000Z', 'fp1');
  `);
  putAvailabilityEvidence(db, {
    gameId: 'g1',
    playerId: 'p2',
    status: 'out',
    source: 'espn-injuries',
    observedAt: '2026-12-18T09:45:00.000Z',
    confidence: 0.95,
    payload: {detail: 'ankle'},
  });
  // Post-cutoff availability for p3 must be ignored at asOf = 2026-12-18T10:00:00.000Z
  putAvailabilityEvidence(db, {
    gameId: 'g1',
    playerId: 'p3',
    status: 'out',
    source: 'espn-injuries',
    observedAt: '2026-12-18T11:00:00.000Z',
    confidence: 0.95,
    payload: {detail: 'late scratch'},
  });
}

test('analyzeTicket flags critic conflicts, pre-cutoff availability, concentration, and ignores post-cutoff leaks', () => {
  const db = openDb(':memory:');
  try {
    seedTicketContext(db);
    const legs = [
      {id: 'l1', gameId: 'g1', playerId: 'p1', playerName: 'Critic Rejected', market: 'threes', side: 'over', line: 1.5, odds: 2.0, modelProbability: 0.65, edge: 0.15, expectedValue: 0.30, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
      {id: 'l2', gameId: 'g1', playerId: 'p2', playerName: 'Out Player', market: 'rebounds', side: 'over', line: 6.5, odds: 1.9, modelProbability: 0.64, edge: 0.11, expectedValue: 0.21, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
      {id: 'l3', gameId: 'g1', playerId: 'p3', playerName: 'Clean Player', market: 'pra', side: 'over', line: 22.5, odds: 1.85, modelProbability: 0.66, edge: 0.12, expectedValue: 0.22, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
      {id: 'l4', gameId: 'g2', playerId: 'p4', playerName: 'Fourth Player', market: 'assists', side: 'over', line: 4.5, odds: 1.95, modelProbability: 0.62, edge: 0.10, expectedValue: 0.20, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
    ];
    const result = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      legs,
      now: '2026-12-18T10:00:00.000Z',
      iterations: 1000,
    });

    assert.equal(result.status, 'completed');
    assert.equal(result.summary.eligibleLegs, 4);
    assert.equal(result.summary.criticConflicts, 1);
    assert.equal(result.summary.availabilityRisks, 1);
    assert.equal(result.summary.recommendedSingles, 2);
    assert.ok(result.recommendedSingles.every(l => l.id === 'l3' || l.id === 'l4'));
    assert.ok(result.multiGame.legs.every(l => l.ticketApproved !== false));
    assert.equal(result.multiGame.legs.length, 2);
    assert.ok(result.shortCombos.twoLeg.legs.every(l => l.ticketApproved !== false));
    assert.equal(result.shortCombos.threeLeg.ticketApproved, false);
    assert.ok(result.conflicts.some(c => c.type === 'TICKET_CONCENTRATION_RISK' && c.gameId === 'g1'));
    const l3 = result.eligible.find(l => l.id === 'l3');
    assert.equal(l3.availabilityStatus, null);
    assert.equal(l3.ticketApproved, true);

    // Different line (2.5 vs 1.5) should not inherit l1's critic conflict
    const diffLine = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
      legs: [{id: 'l1-alt', gameId: 'g1', playerId: 'p1', playerName: 'Critic Rejected', market: 'threes', side: 'over', line: 2.5, odds: 2.5, modelProbability: 0.60, edge: 0.15, expectedValue: 0.50, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'}],
    });
    assert.equal(diffLine.summary.criticConflicts, 0);
    assert.equal(diffLine.eligible[0].ticketApproved, true);

    const badProvenance = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
      legs: [
        {id: 'no-ts', gameId: 'g1', playerId: 'p3', market: 'pra', side: 'over', line: 22.5, odds: 1.85, modelProbability: 0.66, edge: 0.12, expectedValue: 0.22, cutoffAt: '2026-12-18T09:50:00.000Z'},
        {id: 'future-ts', gameId: 'g1', playerId: 'p3', market: 'pra', side: 'over', line: 22.5, odds: 1.85, modelProbability: 0.66, edge: 0.12, expectedValue: 0.22, capturedAt: '2026-12-18T10:30:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
      ],
    });
    assert.equal(badProvenance.summary.eligibleLegs, 0);
    assert.equal(badProvenance.summary.rejectedLegs, 2);
    assert.deepEqual(badProvenance.rejected.map(r => r.reasons[0]).sort(), ['missing-provenance', 'post-cutoff-provenance']);

    // Fabricated odds not matching server prediction_selections must not be approved
    const fabricated = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
      legs: [{id: 'fab', gameId: 'g1', playerId: 'p3', playerName: 'Clean Player', market: 'pra', side: 'over', line: 22.5, odds: 3.5, modelProbability: 0.90, edge: 0.50, expectedValue: 2.15, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'}],
    });
    assert.equal(fabricated.eligible[0].provenanceVerified, false);
    assert.equal(fabricated.eligible[0].ticketApproved, false);
    assert.equal(fabricated.summary.recommendedSingles, 0);

    // Run with generated_at <= asOf but cutoff_at > asOf must not verify
    db.exec(`
      INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
      VALUES ('run-future-cutoff', 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, '2026-12-18T09:00:00.000Z', '2026-12-18T11:00:00.000Z', 'succeeded', '{}');
      INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json)
      VALUES ('pp-fc', 'run-future-cutoff', 'g2', 'p4', '2026-12-18T09:00:00.000Z', '2026-12-18T11:00:00.000Z', '{}', '{}', '{}', '{}');
      INSERT INTO prediction_selections (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at, market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at)
      VALUES ('sel-fc', 'g2:p4:points:over:18.5', 'pp-fc', 'run-future-cutoff', 'g2', 'p4', 'stake', '2026-12-18T09:00:00.000Z', 'points', 'over', 18.5, 2.1, 0.60, 0.12, 0.26, '{}', '2026-12-18T09:00:00.000Z');
    `);
    const futureCutoff = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
      legs: [{id: 'fc-leg', gameId: 'g2', playerId: 'p4', playerName: 'Fourth Player', market: 'points', side: 'over', line: 18.5, odds: 2.1, modelProbability: 0.60, edge: 0.12, expectedValue: 0.26, capturedAt: '2026-12-18T09:00:00.000Z', cutoffAt: '2026-12-18T09:00:00.000Z'}],
    });
    assert.equal(futureCutoff.eligible[0].provenanceVerified, false);
    assert.equal(futureCutoff.eligible[0].ticketApproved, false);
  } finally {
    db.close();
  }
});

test('runTicketAnalysisAgent skips cleanly when no candidate legs exist and serves report + chat', () => {
  const db = openDb(':memory:');
  try {
    const first = runTicketAnalysisAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:00:00.000Z'});
    assert.equal(first.status, 'skipped');
    assert.equal(first.result.skipReason, 'no-candidate-legs');
    assert.equal(first.idempotent, false);

    const second = runTicketAnalysisAgent(db, {sport: 'basketball', season: '2026/27', now: '2026-12-18T10:05:00.000Z'});
    assert.equal(second.idempotent, true);
    assert.equal(second.id, first.id);

    const report = getTicketAnalysisReport(db, {sport: 'basketball', season: '2026/27'});
    assert.equal(report.source, 'latest-run');
    assert.equal(report.runId, first.id);

    const chat = answerAnalystQuestion(db, {
      question: 'How do our SGMs look?',
      sport: 'basketball',
      season: '2026/27',
    });
    assert.equal(chat.intent, 'ticket-analysis');
    assert.ok(chat.answer.includes('Ticket analysis (latest-run'));
    assert.ok(chat.citations.some(c => c.label === 'Ticket analysis'));
  } finally {
    db.close();
  }
});

test('GET and POST /api/agents/ticket-analysis validate and return ticket analysis', async () => {
  const db = openDb(':memory:');
  try {
    seedTicketContext(db);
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

    const badGet = await callRoute({method: 'GET', urlString: '/api/agents/ticket-analysis?minEdge=0.9'});
    assert.equal(badGet.statusCode, 400);

    const futurePost = await callRoute({
      method: 'POST',
      urlString: '/api/agents/ticket-analysis',
      body: {sport: 'basketball', season: '2026/27', now: '2099-01-01T00:00:00.000Z', legs: []},
    });
    assert.equal(futurePost.statusCode, 400);

    const okGet = await callRoute({method: 'GET', urlString: '/api/agents/ticket-analysis?sport=basketball&season=2026%2F27'});
    assert.equal(okGet.statusCode, 200);
    assert.equal(okGet.payload.sport, 'basketball');

    const okPost = await callRoute({
      method: 'POST',
      urlString: '/api/agents/ticket-analysis',
      body: {
        sport: 'basketball',
        season: '2026/27',
        now: '2026-12-18T10:00:00.000Z',
        legs: [
          {id: 'a1', gameId: 'g1', playerId: 'p3', playerName: 'Clean Player', market: 'pra', side: 'over', line: 22.5, odds: 1.85, modelProbability: 0.66, edge: 0.12, expectedValue: 0.22, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
          {id: 'a2', gameId: 'g2', playerId: 'p4', playerName: 'Fourth Player', market: 'assists', side: 'over', line: 4.5, odds: 1.95, modelProbability: 0.62, edge: 0.10, expectedValue: 0.20, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'},
        ],
      },
    });
    assert.equal(okPost.statusCode, 200);
    assert.equal(okPost.payload.status, 'completed');
    assert.equal(okPost.payload.summary.recommendedSingles, 0);
    assert.deepEqual(okPost.payload.rejected.map(leg => leg.reasons), [['market-not-proven'], ['market-not-proven']]);

    putAvailabilityEvidence(db, {
      gameId: 'g2',
      playerId: 'p4',
      status: 'questionable',
      source: 'espn-injuries',
      observedAt: '2026-12-18T09:50:00.000Z',
      confidence: 0.8,
      payload: {detail: 'knee'},
    });
    const qResult = analyzeTicket(db, {
      sport: 'basketball',
      season: '2026/27',
      now: '2026-12-18T10:00:00.000Z',
      legs: [{id: 'q1', gameId: 'g2', playerId: 'p4', playerName: 'Fourth Player', market: 'assists', side: 'over', line: 4.5, odds: 1.95, modelProbability: 0.62, edge: 0.10, expectedValue: 0.20, capturedAt: '2026-12-18T09:50:00.000Z', cutoffAt: '2026-12-18T09:50:00.000Z'}],
    });
    assert.equal(qResult.eligible[0].ticketApproved, false);
    assert.equal(qResult.summary.recommendedSingles, 0);
  } finally {
    db.close();
  }
});
