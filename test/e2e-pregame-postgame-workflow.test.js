'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {runPredictionCycle} = require('../server/run-predictions');
const {settlePredictions} = require('../server/prediction-settlement');
const {settleSelections} = require('../server/selection-settlement');
const {runHeadAnalyst} = require('../server/agents/head-analyst');
const {runPostGameAnalyst} = require('../server/agents/post-game');
const {getAgentEffectiveness} = require('../server/agent-effectiveness');
const {getPostGameIntelligence} = require('../server/agent-postgame-report');
const {runStrategyResearch} = require('../server/agents/strategy-research');

test('end-to-end pregame-to-postgame agent workflow validates acceptance criteria', () => {
  const db = openDb(':memory:');
  try {
    const pregameNow = '2026-12-18T22:00:00.000Z';
    const tipoffAt = '2026-12-19T00:00:00.000Z';
    const postgameNow = '2026-12-19T04:00:00.000Z';

    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('t-h', 'basketball', 'NBA', 'Home', 1), ('t-a', 'basketball', 'NBA', 'Away', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES
      ('p-1', 'basketball', 'Star Guard', '2026-12-01T00:00:00.000Z')`).run();

    // Historical games so rolling-form can forecast Star Guard cleanly.
    for (let i = 1; i <= 5; i++) {
      const gId = `g-hist-${i}`;
      const sched = `2026-12-${10 + i}T00:00:00.000Z`;
      db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
        (?, 'basketball', 'NBA', '2026/27', ?, 'final', 't-h', 't-a', 'espn', ?)`).run(gId, sched, sched);
      db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, counts_json, played, updated_at) VALUES
        (?, 'p-1', 't-h', 'espn', 34, 26, '{"reb":5,"ast":7,"fg3m":3,"tov":2,"blk":0,"stl":1,"pf":2}', 1, ?)`).run(gId, sched);
    }

    // Upcoming scheduled game + pregame market quote + fresh availability snapshot.
    db.prepare(`INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES
      ('g-next', 'basketball', 'NBA', '2026/27', ?, 'scheduled', 't-h', 't-a', 'espn', ?)`).run(tipoffAt, pregameNow);
    db.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, team_id, scope, market, selection, line, odds, over_odds, under_odds, payload_json, imported_at) VALUES
      ('ml-next', 'stake', ?, 'g-next', 'p-1', 't-h', 'player', 'points', 'over', 18.5, 2.10, 2.10, 1.75, '{}', ?)`).run(pregameNow, pregameNow);
    db.prepare(`INSERT INTO player_availability_evidence (game_id, player_id, status, expected_role, starter_status, source, observed_at, confidence, payload_json) VALUES
      ('g-next', 'p-1', 'available', 'starter', 'confirmed', 'espn', ?, 0.95, '{}')`).run(pregameNow);

    // Step 1-2: Pregame forecast + selection ledger recording via production cycle.
    const cycle = runPredictionCycle(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: pregameNow});
    assert.ok(cycle.run?.id);
    assert.equal(cycle.predictions, 1);

    const ledgerCount = db.prepare('SELECT COUNT(*) AS c FROM prediction_selections WHERE run_id = ?').get(cycle.run.id).c;
    assert.ok(ledgerCount >= 1, 'production prediction cycle should record quote-backed selection(s)');

    // Step 3: Run Head Analyst (Integrity -> Research -> Minutes -> Analyst -> Critic).
    const head = runHeadAnalyst(db, {sport: 'basketball', season: '2026/27', now: pregameNow, horizonHours: 24});
    assert.equal(head.status, 'completed');
    assert.equal(head.result.agents.analyst.status, 'completed');
    assert.equal(head.result.agents.critic.status, 'completed');

    const decisions = db.prepare('SELECT decision, reason_codes_json AS reasonCodesJson FROM agent_decisions').all();
    assert.equal(decisions.length, 2, 'both analyst and critic recorded pregame decisions');
    assert.equal(decisions.some(d => d.reasonCodesJson.includes('MISSING_AVAILABILITY')), false, 'pre-cutoff availability snapshot should be consumed');

    // Step 4: Game finishes -> import final box score -> settle predictions & selections.
    db.prepare(`UPDATE games SET status = 'final', updated_at = ? WHERE id = 'g-next'`).run(postgameNow);
    db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, minutes, points, counts_json, played, updated_at) VALUES
      ('g-next', 'p-1', 't-h', 'espn', 36, 28, '{"reb":6,"ast":8,"fg3m":4,"tov":1,"blk":0,"stl":2,"pf":2}', 1, ?)`).run(postgameNow);

    const settledPreds = settlePredictions(db, {now: postgameNow});
    assert.equal(settledPreds, 1);
    const settledSels = settleSelections(db, {now: postgameNow, sport: 'basketball', season: '2026/27'});
    assert.equal(settledSels.totalFinalSelections, 1);
    assert.equal(settledSels.settled, 1);
    assert.equal(settledSels.failedCount, 0);

    // Step 5: Effectiveness, Post-game intelligence, and Strategy reports reflect settled data.
    const eff = getAgentEffectiveness(db, {sport: 'basketball', season: '2026/27'});
    assert.equal(eff.cohorts.baseline.settledSelections, 1);
    assert.equal(eff.cohorts.baseline.wins, 1);

    const pgRun = runPostGameAnalyst(db, {sport: 'basketball', season: '2026/27', runId: cycle.run.id, now: postgameNow});
    assert.equal(pgRun.status, 'completed');

    const postgame = getPostGameIntelligence(db, {sport: 'basketball', season: '2026/27', limit: 50});
    assert.equal(postgame.summary.analyzedSelections, 1);
    assert.equal(postgame.summary.wins, 1);

    const strategy = runStrategyResearch(db, {sport: 'basketball', season: '2026/27', minSample: 1, now: postgameNow});
    assert.equal(strategy.status, 'completed');
    assert.equal(strategy.result.settledSelections, 1);
  } finally {
    db.close();
  }
});
