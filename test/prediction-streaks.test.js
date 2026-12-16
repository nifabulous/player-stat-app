'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importMarketLines} = require('../server/market-lines');
const {
  STREAK_METRICS,
  STREAK_MODES,
  STREAK_WINDOW,
  metricValue,
  qualifiesByMode,
  listPredictionStreaks,
} = require('../server/prediction-streaks');

function seedEntities(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('streak-home', 'basketball', 'NBA', 'Streak Home', 1),
      ('streak-away', 'basketball', 'NBA', 'Streak Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('streak-p1', 'basketball', 'Streak Player One', NULL, '2026-11-01T00:00:00.000Z'),
      ('streak-p2', 'basketball', 'Streak Player Two', NULL, '2026-11-01T00:00:00.000Z');
  `);
}

function insertGame(db, {id, date, status = 'final', homeScore = 100, awayScore = 90} = {}) {
  db.prepare(`INSERT INTO games
    (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
    VALUES (?, 'basketball', 'NBA', '2026/27', ?, ?, 'streak-home', 'streak-away', ?, ?, 'fixture', ?)`).run(
    id, `${date}T10:00:00.000Z`, status, homeScore, awayScore, `${date}T12:00:00.000Z`,
  );
}

function insertLine(db, {gameId, playerId = 'streak-p1', teamId = 'streak-home', minutes = 30, points = 12, counts = {}, played = 1} = {}) {
  db.prepare(`INSERT INTO player_game_lines
    (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at, played, availability_status, not_played_reason)
    VALUES (?, ?, ?, 'fixture', 1, 'PG', ?, ?, ?, NULL, NULL, ?, ?, ?, NULL)`).run(
    gameId, playerId, teamId, minutes, points, JSON.stringify({
      gp: played, min: minutes, fga: 10, fgm: 5, tpa: 3, tpm: 2, fta: 2, ftm: 2,
      reb: 5, ast: 4, stl: 1, blk: 1, tov: 2, pf: 2, q1pts: 4, ...counts,
    }), `${gameId}-updated`, played, played ? 'played' : 'did-not-play',
  );
}

function seedPlayerHistory(db) {
  for (let i = 1; i <= 22; i++) {
    const day = String(i).padStart(2, '0');
    const id = `streak-final-${day}`;
    insertGame(db, {id, date: `2026-11-${day}`, homeScore: 12, awayScore: 90});
    insertLine(db, {gameId: id, points: 12, counts: {reb: 6, ast: 5, tpm: 2}});
  }
  insertGame(db, {id: 'streak-zero', date: '2026-11-23', homeScore: 0, awayScore: 90});
  insertLine(db, {gameId: 'streak-zero', minutes: 24, points: 0, counts: {reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0, q1pts: 0, tpm: 0}});
  insertGame(db, {id: 'streak-dnp', date: '2026-11-24', homeScore: null, awayScore: null});
  insertLine(db, {gameId: 'streak-dnp', minutes: 0, points: 99, played: 0, counts: {reb: 99, ast: 99}});
  insertGame(db, {id: 'streak-postponed', date: '2026-11-25', status: 'postponed', homeScore: null, awayScore: null});
  insertLine(db, {gameId: 'streak-postponed', points: 99});
  insertGame(db, {id: 'streak-future', date: '2026-12-03', homeScore: 100, awayScore: 90});
  insertLine(db, {gameId: 'streak-future', points: 99});
}

test('defines the approved thresholds and metric derivations', () => {
  assert.equal(STREAK_WINDOW, 20);
  assert.deepEqual(STREAK_MODES, ['perfect', 'strong', 'all']);
  assert.deepEqual(Object.fromEntries(Object.entries(STREAK_METRICS).map(([key, value]) => [key, value.threshold])), {
    points: 10,
    rebounds: 5,
    assists: 4,
    threes: 2,
    turnovers: 2,
    blocks: 1,
    pointsRebounds: 15,
    pointsAssists: 15,
    pra: 20,
    assistsRebounds: 8,
    stealsBlocks: 1.5,
    firstQuarterPoints: 4,
    personalFouls: 2,
  });
  const line = {points: 12, counts: {reb: 6, ast: 5, stl: 1, blk: 1, tov: 2, pf: 2, q1pts: 4, tpm: 2}};
  assert.equal(metricValue(line, 'pointsRebounds'), 18);
  assert.equal(metricValue(line, 'pointsAssists'), 17);
  assert.equal(metricValue(line, 'pra'), 23);
  assert.equal(metricValue(line, 'assistsRebounds'), 11);
  assert.equal(metricValue(line, 'stealsBlocks'), 2);
  assert.equal(metricValue(line, 'firstQuarterPoints'), 4);
  assert.equal(metricValue(line, 'personalFouls'), 2);
  assert.equal(metricValue({points: 12, counts: {}}, 'rebounds'), null);
  assert.equal(qualifiesByMode(5, 5, 'perfect'), true);
  assert.equal(qualifiesByMode(4, 5, 'strong'), true);
  assert.equal(qualifiesByMode(3, 5, 'strong'), false);
  assert.equal(qualifiesByMode(3, 5, 'all'), true);
});

test('uses the latest 20 eligible player games and excludes DNP, postponed, future, and incomplete metric rows', () => {
  const db = openDb(':memory:');
  seedEntities(db);
  seedPlayerHistory(db);
  const result = listPredictionStreaks(db, {
    season: '2026/27',
    date: '2026-11-28',
    cutoffAt: '2026-11-28T00:00:00.000Z',
    scope: 'player',
    metric: 'points',
    mode: 'all',
  });
  const row = result.rows.find(item => item.playerId === 'streak-p1');
  assert.ok(row);
  assert.equal(row.sample, 20);
  assert.equal(row.hits, 19);
  assert.equal(row.hitRate, 0.95);
  assert.deepEqual(row.recentValues.at(-1), 0);
  assert.equal(row.recentValues.length, 5);
  assert.equal(row.dataQuality.excludedDidNotPlay, 1);
  assert.equal(result.rows.some(item => item.lastGameDate === '2026-12-03'), false);
  db.close();
});

test('aggregates complete team games and exposes unsupported team metrics explicitly', () => {
  const db = openDb(':memory:');
  seedEntities(db);
  for (let i = 1; i <= 5; i++) {
    const date = `2026-11-${String(i).padStart(2, '0')}`;
    const id = `streak-team-${i}`;
    insertGame(db, {id, date, homeScore: 20, awayScore: 90});
    insertLine(db, {gameId: id, playerId: 'streak-p1', points: 12, counts: {reb: 6, ast: 5, q1pts: 4}});
    insertLine(db, {gameId: id, playerId: 'streak-p2', points: 8, counts: {reb: 4, ast: 3, q1pts: 2}});
  }
  const points = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-10', cutoffAt: '2026-11-10T00:00:00.000Z',
    scope: 'team', metric: 'points', mode: 'perfect', teamId: 'streak-home',
  });
  assert.equal(points.rows.length, 1);
  assert.equal(points.rows[0].sample, 5);
  assert.equal(points.rows[0].hits, 5);
  const q1 = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-10', cutoffAt: '2026-11-10T00:00:00.000Z',
    scope: 'team', metric: 'firstQuarterPoints', mode: 'all', teamId: 'streak-home',
  });
  assert.equal(q1.rows.length, 0);
  assert.equal(q1.unsupported.reason, 'team metric is not backed by a reliable team aggregate');
  db.close();
});

test('joins fresh Stake alternates and computes exact pre-game line history by direction', () => {
  const db = openDb(':memory:');
  seedEntities(db);
  for (let i = 1; i <= 6; i++) {
    const date = `2026-11-${String(i).padStart(2, '0')}`;
    const id = `streak-market-final-${i}`;
    const points = i <= 4 ? 12 : 9;
    insertGame(db, {id, date, homeScore: points, awayScore: 90});
    insertLine(db, {gameId: id, points});
    importMarketLines(db, {
      provider: 'stake-sportsbook', capturedAt: `${date}T08:00:00.000Z`, now: `${date}T08:01:00.000Z`,
      rows: [{gameId: id, playerId: 'streak-p1', market: 'points', line: 10.5, overOdds: 1.9, underOdds: 1.9}],
    });
  }
  insertGame(db, {id: 'streak-market-upcoming', date: '2026-11-07', status: 'scheduled', homeScore: null, awayScore: null});
  importMarketLines(db, {
    provider: 'fixture-book', capturedAt: '2026-11-06T08:00:00.000Z', now: '2026-11-06T08:01:00.000Z',
    rows: [{gameId: 'streak-market-upcoming', playerId: 'streak-p1', market: 'points', line: 8.5, overOdds: 1.9, underOdds: 1.9}],
  });
  importMarketLines(db, {
    provider: 'stake-sportsbook', capturedAt: '2026-11-06T08:00:00.000Z', now: '2026-11-06T08:01:00.000Z',
    rows: [
      {gameId: 'streak-market-upcoming', playerId: 'streak-p1', market: 'points', line: 10.5, overOdds: 1.9, underOdds: 1.9},
      {gameId: 'streak-market-upcoming', playerId: 'streak-p1', market: 'points', line: 15.5, overOdds: 2.2, underOdds: 1.6},
    ],
  });
  const result = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-07', cutoffAt: '2026-11-07T00:00:00.000Z',
    scope: 'player', metric: 'points', mode: 'all', playerId: 'streak-p1',
  });
  const row = result.rows[0];
  assert.equal(row.currentLineStatus, 'fresh');
  assert.equal(row.currentLines.length, 2);
  assert.equal(row.currentLine.line, 10.5);
  assert.equal(row.lineHistoryStatus, 'ready');
  assert.equal(row.lineSample, 6);
  assert.equal(row.lineOverHits, 4);
  assert.equal(row.lineUnderHits, 2);
  assert.equal(row.lineOverHitRate, 4 / 6);
  assert.equal(row.lineHitRate, 4 / 6);
  assert.equal(row.linePushes, 0);
  db.close();
});

test('excludes exact pushes from over and under hit-rate denominators', () => {
  const db = openDb(':memory:');
  seedEntities(db);
  const values = [12, 12, 10, 9, 9];
  values.forEach((points, index) => {
    const date = `2026-10-${String(index + 1).padStart(2, '0')}`;
    const id = `streak-push-${index + 1}`;
    insertGame(db, {id, date, homeScore: points, awayScore: 90});
    insertLine(db, {gameId: id, points});
    importMarketLines(db, {
      provider: 'stake-sportsbook', capturedAt: `${date}T08:00:00.000Z`, now: `${date}T08:01:00.000Z`,
      rows: [{gameId: id, playerId: 'streak-p1', market: 'points', line: 10, overOdds: 1.9, underOdds: 1.9}],
    });
  });
  const result = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-01', cutoffAt: '2026-11-01T00:00:00.000Z',
    scope: 'player', metric: 'points', mode: 'all', playerId: 'streak-p1',
  });
  const row = result.rows[0];
  assert.equal(row.lineSample, 5);
  assert.equal(row.linePushes, 1);
  assert.equal(row.lineDecisionSample, 4);
  assert.equal(row.lineOverHitRate, 0.5);
  assert.equal(row.lineUnderHitRate, 0.5);
  db.close();
});

test('relative basis derives floor from earlier baseline games and ranks higher-floor stars first', t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  seedEntities(db);
  // 5 earlier baseline games (Oct 1-5) + 10 graded recent games (Oct 6-15)
  for (let i = 1; i <= 15; i++) {
    const date = `2026-10-${String(i).padStart(2, '0')}`;
    const id = `rel-${i}`;
    insertGame(db, {id, date, homeScore: 40, awayScore: 90});
    // p1 earlier baseline: 22,24,25,26,28 -> 25th pct floor = 24; recent 10: all >= 25
    insertLine(db, {gameId: id, playerId: 'streak-p1', points: i <= 5 ? 20 + i * 2 : 25 + (i - 5)});
    // p2 earlier baseline: 7,8,9,10,11 -> 25th pct floor = 8; recent 10: all >= 9
    insertLine(db, {gameId: id, playerId: 'streak-p2', points: i <= 5 ? 6 + i : 9 + (i % 3)});
  }
  const perfect = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-01', cutoffAt: '2026-11-01T00:00:00.000Z',
    scope: 'player', metric: 'points', mode: 'perfect', basis: 'relative', includeEvidence: false,
  });
  assert.equal(perfect.rows.length, 2);
  assert.equal(perfect.rows[0].playerId, 'streak-p1');
  assert.equal(perfect.rows[0].threshold, 24);
  assert.equal(perfect.rows[0].hits, 10);
  assert.equal(perfect.rows[1].playerId, 'streak-p2');
  assert.equal(perfect.rows[1].threshold, 8);

  const teamNormalized = listPredictionStreaks(db, {
    season: '2026/27', date: '2026-11-01', cutoffAt: '2026-11-01T00:00:00.000Z',
    scope: 'team', metric: 'points', mode: 'all', basis: 'relative', includeEvidence: false,
  });
  assert.equal(teamNormalized.basis, 'canonical');
});
