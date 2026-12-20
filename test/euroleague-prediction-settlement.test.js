'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {euroleague} = require('../server/providers/basketball');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {createBasketballAdapter} = require('../server/basketball/adapter');
const {settleBasketballSelections} = require('../server/basketball/settlement');

const DRAFT_MIGRATION_SQL = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'migration-drafts', 'basketball', '001_basketball_memberships_and_workload.sql'),
  'utf8',
);

test('EuroLeague end-to-end: import -> predict -> settle player props, DNP void, missing stat guard, and team markets', () => {
  const db = openDb(':memory:');
  db.exec(DRAFT_MIGRATION_SQL);
  try {
    const pregameBatch = euroleague.buildEuroLeagueBatch({
      season: '2026/27',
      fetchedAt: '2026-12-18T10:00:00.000Z',
      schedulePayload: [
        {
          gameCode: 1,
          date: '2026-12-10T19:00:00.000Z',
          played: true,
          home: {code: 'RMB', name: 'Real Madrid', score: 85},
          away: {code: 'OLY', name: 'Olympiacos', score: 78},
        },
        {
          gameCode: 2,
          date: '2026-12-20T19:00:00.000Z',
          played: false,
          home: {code: 'RMB', name: 'Real Madrid'},
          away: {code: 'OLY', name: 'Olympiacos'},
        },
      ],
      boxscoresByGameCode: {
        1: {
          local: {
            players: [
              {player: {person: {code: 'P001', name: 'Mario Hezonja'}}, timePlayed: '30:00', startFive: true, points: 55, totalRebounds: 6, assistances: 3},
              {player: {person: {code: 'P002', name: 'Facundo Campazzo'}}, timePlayed: '28:00', startFive: true, points: 30, totalRebounds: 3, assistances: 8},
            ],
          },
          road: {
            players: [
              {player: {person: {code: 'P101', name: 'Sasha Vezenkov'}}, timePlayed: '32:00', startFive: true, points: 78, totalRebounds: 9, assistances: 2},
            ],
          },
        },
      },
    });
    importBasketballBatch(db, pregameBatch, {now: '2026-12-18T10:00:00.000Z'});

    const adapter = createBasketballAdapter(db);
    assert.equal(adapter.getCompetitions().length, 15);
    assert.equal(adapter.getDataHealth({league: 'EuroLeague'}).gamesByStatus.final, 1);

    const generated = adapter.generatePredictions({
      league: 'EuroLeague',
      season: '2026/27',
      now: '2026-12-18T12:00:00.000Z',
    });
    assert.equal(generated.run.league, 'EuroLeague');
    assert.equal(generated.predictions.length, 3);

    const nextGame = adapter.getFixtures({league: 'EuroLeague', status: 'scheduled'})[0];
    const teamProj = adapter.projectTeamMarkets({gameId: nextGame.id, league: 'EuroLeague', season: '2026/27', cutoffAt: '2026-12-18T12:00:00.000Z'});
    assert.ok(teamProj.home.points.estimate > 0);

    const hezonjaId = db.prepare(`SELECT id FROM canonical_players WHERE display_name = 'Mario Hezonja'`).get().id;
    const campazzoId = db.prepare(`SELECT id FROM canonical_players WHERE display_name = 'Facundo Campazzo'`).get().id;
    const predByPlayer = Object.fromEntries(generated.predictions.map(p => [p.playerId, p.id]));

    // Record selections for gameCode 2
    const insertSel = db.prepare(`INSERT INTO prediction_selections
      (id, selection_key, prediction_id, run_id, game_id, player_id, provider, quote_captured_at,
       market, side, line, odds, model_probability, edge, expected_value, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'stake-sportsbook', '2026-12-18T12:00:00.000Z', ?, ?, ?, ?, 0.65, 0.15, 0.15, '{}', '2026-12-18T12:00:00.000Z')`);

    insertSel.run('sel-el-pts', 'key-el-pts', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'points', 'over', 18.5, 1.9);
    insertSel.run('sel-el-dnp', 'key-el-dnp', predByPlayer[campazzoId], generated.run.id, nextGame.id, campazzoId, 'assists', 'over', 5.5, 1.85);
    insertSel.run('sel-el-pf-missing', 'key-el-pf', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'personalFouls', 'under', 2.5, 1.8);
    insertSel.run('sel-el-total', 'key-el-total', predByPlayer[hezonjaId], generated.run.id, nextGame.id, null, 'total', 'over', 155.5, 1.9);
    insertSel.run('sel-el-q1', 'key-el-q1', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'points_q1', 'over', 37.5, 1.9);
    insertSel.run('sel-el-team-q2', 'key-el-team-q2', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'team_points_q2', 'over', 20.5, 1.9);
    db.prepare('UPDATE prediction_selections SET snapshot_json = ? WHERE id = ?').run(JSON.stringify({teamId: nextGame.homeTeamId}), 'sel-el-team-q2');

    // Import final result for gameCode 2 (RMB 84 - OLY 78; Hezonja 84 pts, Campazzo DNP, no fouls reported)
    const finalBatch = euroleague.buildEuroLeagueBatch({
      season: '2026/27',
      fetchedAt: '2026-12-20T22:00:00.000Z',
      schedulePayload: [
        {
          gameCode: 2,
          date: '2026-12-20T19:00:00.000Z',
          played: true,
          home: {code: 'RMB', name: 'Real Madrid', score: 84, partials: [20, 21, 22, 21]},
          away: {code: 'OLY', name: 'Olympiacos', score: 78, partials: [18, 20, 19, 21]},
        },
      ],
      boxscoresByGameCode: {
        2: {
          local: {
            players: [
              {player: {person: {code: 'P001', name: 'Mario Hezonja'}}, timePlayed: '34:00', startFive: true, points: 84, totalRebounds: 7, assistances: 4},
              {player: {person: {code: 'P002', name: 'Facundo Campazzo'}}, timePlayed: 'DNP', played: false, startFive: false, points: 0},
            ],
          },
          road: {
            players: [
              {player: {person: {code: 'P101', name: 'Sasha Vezenkov'}}, timePlayed: '33:00', startFive: true, points: 78, totalRebounds: 8, assistances: 3},
            ],
          },
        },
      },
    });
    importBasketballBatch(db, finalBatch, {now: '2026-12-20T22:00:00.000Z'});

    // Backdated settlement before finalBatch was observed (22:00Z) must not settle future-observed results
    const backdated = settleBasketballSelections(db, {league: 'EuroLeague', season: '2026/27', now: '2026-12-20T21:00:00.000Z'});
    assert.equal(backdated.settled, 0);
    assert.equal(backdated.voided, 0);

    const settled = adapter.settleSelections({league: 'EuroLeague', season: '2026/27', now: '2026-12-20T22:05:00.000Z'});
    assert.equal(settled.predictionSettlement, 3);
    assert.equal(settled.selectionSettlement.settled, 4);
    assert.equal(settled.selectionSettlement.voided, 1);
    assert.equal(settled.selectionSettlement.skipped, 1);

    const byId = Object.fromEntries(
      db.prepare('SELECT selection_id AS selectionId, status, actual_value AS actualValue, profit FROM prediction_selection_results').all()
        .map(row => [row.selectionId, row]),
    );
    assert.equal(byId['sel-el-pts'].status, 'won');
    assert.equal(byId['sel-el-pts'].actualValue, 84);
    assert.equal(byId['sel-el-total'].status, 'won');
    assert.equal(byId['sel-el-total'].actualValue, 162);
    assert.equal(byId['sel-el-q1'].status, 'won');
    assert.equal(byId['sel-el-q1'].actualValue, 38);
    assert.equal(byId['sel-el-team-q2'].status, 'won');
    assert.equal(byId['sel-el-team-q2'].actualValue, 21);
    assert.equal(byId['sel-el-dnp'].status, 'void');
    assert.equal(byId['sel-el-pf-missing'], undefined);

    // Selection created after now must not be settled
    insertSel.run('sel-el-future', 'key-el-future', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'points', 'over', 18.5, 1.9);
    db.prepare(`UPDATE prediction_selections SET created_at = '2026-12-20T23:00:00.000Z' WHERE id = 'sel-el-future'`).run();
    const beforeFutureSel = settleBasketballSelections(db, {league: 'EuroLeague', season: '2026/27', now: '2026-12-20T22:10:00.000Z'});
    assert.equal(beforeFutureSel.settled, 0);

    // Selection with quote_captured_at after the final result was observed (22:00Z) must not be settled even at a later now
    insertSel.run('sel-el-post-result', 'key-el-post-result', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'points', 'over', 18.5, 1.9);
    db.prepare(`UPDATE prediction_selections SET quote_captured_at = '2026-12-20T22:01:00.000Z', created_at = '2026-12-20T22:01:00.000Z' WHERE id = 'sel-el-post-result'`).run();
    const postResultCheck = settleBasketballSelections(db, {league: 'EuroLeague', season: '2026/27', now: '2026-12-20T22:15:00.000Z'});
    assert.equal(postResultCheck.settled, 0);

    // Post-tipoff or exact-tipoff selection (at/after scheduled_at 19:00Z) must not be settled
    insertSel.run('sel-el-post-tipoff', 'key-el-post-tipoff', predByPlayer[hezonjaId], generated.run.id, nextGame.id, hezonjaId, 'points', 'over', 18.5, 1.9);
    db.prepare(`UPDATE prediction_selections SET quote_captured_at = '2026-12-20T19:00:00.000Z', created_at = '2026-12-20T19:00:00.000Z' WHERE id = 'sel-el-post-tipoff'`).run();
    const postTipoffCheck = settleBasketballSelections(db, {league: 'EuroLeague', season: '2026/27', now: '2026-12-20T22:15:00.000Z'});
    assert.equal(postTipoffCheck.settled, 0);

    // Partial/live player line updated BEFORE finalObservedAt (22:00Z) must not be settled
    const sashaId = db.prepare(`SELECT id FROM canonical_players WHERE display_name = 'Sasha Vezenkov'`).get().id;
    db.prepare(`UPDATE player_game_lines SET updated_at = '2026-12-20T20:00:00.000Z' WHERE game_id = ? AND player_id = ?`).run(nextGame.id, sashaId);
    insertSel.run('sel-el-partial-line', 'key-el-partial-line', predByPlayer[sashaId], generated.run.id, nextGame.id, sashaId, 'points', 'over', 18.5, 1.9);
    const partialLineCheck = settleBasketballSelections(db, {league: 'EuroLeague', season: '2026/27', now: '2026-12-20T22:15:00.000Z'});
    assert.equal(partialLineCheck.settled, 0);

    // getPlayerHistory must respect l.updated_at <= cutoffAt
    const historyAtCutoff = adapter.getPlayerHistory({playerId: hezonjaId, league: 'EuroLeague', cutoffAt: '2026-12-20T21:00:00.000Z'});
    assert.equal(historyAtCutoff.length, 1);
  } finally {
    db.close();
  }
});
