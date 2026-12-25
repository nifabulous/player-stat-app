'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importBasketballBatch} = require('../server/basketball/history-import');

const TIP = '2026-12-22T19:00:00.000Z';

function line(providerPlayerId, providerName, providerTeamId, points) {
  return {providerPlayerId, providerName, providerTeamId, played: true, minutes: 30, points, counts: {gp: 1, min: 30}};
}

function batch(provider, game) {
  const prefix = provider === 'euroleague-api' ? 'el' : 'fs';
  return {
    sport: 'basketball',
    league: 'EuroLeague',
    season: '2026/27',
    provider,
    teams: [
      {providerTeamId: `${prefix}-rmb`, name: 'Real Madrid'},
      {providerTeamId: `${prefix}-oly`, name: 'Olympiacos'},
    ],
    games: [{
      providerGameId: `${prefix}-game-1`,
      scheduledAt: TIP,
      homeProviderTeamId: `${prefix}-rmb`,
      awayProviderTeamId: `${prefix}-oly`,
      homeScore: null,
      awayScore: null,
      playerLines: [],
      ...game,
    }],
  };
}

const flashscoreFinal = () => batch('flashscore-web', {status: 'final', homeScore: 80, awayScore: 70});
const euroleagueScheduled = () => batch('euroleague-api', {status: 'scheduled'});
const euroleagueFinal = (overrides = {}) => batch('euroleague-api', {
  status: 'final',
  homeScore: 80,
  awayScore: 70,
  periodScores: {home: [20, 20, 20, 20], away: [20, 20, 20, 10]},
  playerLines: [line('el-p1', 'Home Player', 'el-rmb', 80), line('el-p2', 'Away Player', 'el-oly', 70)],
  ...overrides,
});

function storedGame(db) {
  return {...db.prepare(`SELECT status, home_score AS homeScore, away_score AS awayScore,
    selected_source AS selectedSource, updated_at AS updatedAt FROM games`).get()};
}

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

function withDb(fn) {
  const db = openDb(':memory:');
  try {
    fn(db);
  } finally {
    db.close();
  }
}

function assertBackfilled(db, result, before) {
  assert.equal(result.playerLinesChanged, 2);
  assert.equal(result.backfilledLineGames, 1);
  assert.equal(result.skippedFinalGames, 0);
  assert.deepEqual(result.playerLineConflicts, []);
  assert.equal(count(db, 'games'), 1);
  assert.deepEqual(storedGame(db), before);
  assert.equal(count(db, 'player_game_lines'), 2);
  assert.equal(db.prepare("SELECT status FROM game_sources WHERE provider = 'euroleague-api'").get().status, 'final');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM basketball_period_scores WHERE provider = 'euroleague-api'").get().count, 4);
}

test('adds player lines to a game Flashscore marked final while the EuroLeague source was still scheduled', () => withDb(db => {
  importBasketballBatch(db, euroleagueScheduled(), {now: '2026-12-20T18:00:00.000Z'});
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});
  const before = storedGame(db);
  assert.equal(before.selectedSource, 'flashscore-web');

  const result = importBasketballBatch(db, euroleagueFinal(), {now: '2026-12-23T08:00:00.000Z'});
  assertBackfilled(db, result, before);

  const second = importBasketballBatch(db, euroleagueFinal(), {now: '2026-12-24T08:00:00.000Z'});
  assert.equal(second.playerLinesChanged, 0);
  assert.equal(second.backfilledLineGames, 0);
  assert.equal(second.skippedFinalGames, 1);
  assert.equal(db.prepare('SELECT MAX(updated_at) AS updatedAt FROM player_game_lines').get().updatedAt, '2026-12-23T08:00:00.000Z');
}));

test('adds player lines when EuroLeague first sees a game after Flashscore marked it final', () => withDb(db => {
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});
  const before = storedGame(db);

  const result = importBasketballBatch(db, euroleagueFinal(), {now: '2026-12-23T08:00:00.000Z'});
  assertBackfilled(db, result, before);
}));

test('reports a score disagreement instead of adding lines or changing the stored score', () => withDb(db => {
  importBasketballBatch(db, euroleagueScheduled(), {now: '2026-12-20T18:00:00.000Z'});
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});
  const before = storedGame(db);

  const result = importBasketballBatch(db, euroleagueFinal({
    homeScore: 82,
    playerLines: [line('el-p1', 'Home Player', 'el-rmb', 82), line('el-p2', 'Away Player', 'el-oly', 70)],
  }), {now: '2026-12-23T08:00:00.000Z'});

  assert.equal(result.backfilledLineGames, 0);
  assert.equal(result.skippedFinalGames, 1);
  assert.equal(result.playerLineConflicts.length, 1);
  assert.equal(result.playerLineConflicts[0].providerGameId, 'el-game-1');
  assert.equal(result.playerLineConflicts[0].reason, 'score-mismatch');
  assert.deepEqual(result.playerLineConflicts[0].stored, {homeScore: 80, awayScore: 70});
  assert.deepEqual(result.playerLineConflicts[0].incoming, {homeScore: 82, awayScore: 70});
  assert.deepEqual(storedGame(db), before);
  assert.equal(count(db, 'player_game_lines'), 0);
  assert.equal(count(db, 'basketball_period_scores'), 0);
  const run = db.prepare('SELECT warning_count AS warningCount, summary_json AS summaryJson FROM import_runs ORDER BY rowid DESC LIMIT 1').get();
  assert.equal(run.warningCount, 1);
  assert.equal(JSON.parse(run.summaryJson).playerLineConflicts[0].reason, 'score-mismatch');
}));

test('reports a home and away mismatch instead of adding lines', () => withDb(db => {
  importBasketballBatch(db, euroleagueScheduled(), {now: '2026-12-20T18:00:00.000Z'});
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});

  const result = importBasketballBatch(db, euroleagueFinal({
    homeProviderTeamId: 'el-oly',
    awayProviderTeamId: 'el-rmb',
  }), {now: '2026-12-23T08:00:00.000Z'});

  assert.equal(result.playerLineConflicts[0].reason, 'team-mismatch');
  assert.equal(count(db, 'player_game_lines'), 0);
}));

test('does not add lines from a source that is not final yet', () => withDb(db => {
  importBasketballBatch(db, euroleagueScheduled(), {now: '2026-12-20T18:00:00.000Z'});
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});

  const result = importBasketballBatch(db, euroleagueFinal({status: 'live'}), {now: '2026-12-22T22:30:00.000Z'});

  assert.equal(result.playerLinesChanged, 0);
  assert.deepEqual(result.playerLineConflicts, []);
  assert.equal(count(db, 'player_game_lines'), 0);
}));

test('does not treat two missing scores as agreement', () => withDb(db => {
  importBasketballBatch(db, euroleagueScheduled(), {now: '2026-12-20T18:00:00.000Z'});
  importBasketballBatch(db, flashscoreFinal(), {now: '2026-12-22T22:00:00.000Z'});
  db.prepare('UPDATE games SET home_score = NULL, away_score = NULL').run();

  const result = importBasketballBatch(db, euroleagueFinal({homeScore: null, awayScore: null}), {now: '2026-12-23T08:00:00.000Z'});

  assert.equal(result.playerLineConflicts[0].reason, 'score-mismatch');
  assert.equal(result.backfilledLineGames, 0);
  assert.equal(count(db, 'player_game_lines'), 0);
}));
