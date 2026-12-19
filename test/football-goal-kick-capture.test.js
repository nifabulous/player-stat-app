'use strict';

// F05: capturing team goal kicks and throw-ins. The columns come from a migration draft that the platform
// workstream numbers, so the writer must work with and without them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-linking');
const {writeMatchTeamStats, backfillFlashscoreTeamStats} = require('../server/football-team-stats');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'server', 'migrations', '033-football-team-goal-kicks-throw-ins.sql'), 'utf8');
const NOW = () => '2026-12-18T12:00:00.000Z';

// Migration 033 adds these columns when the database opens. Dropping them rebuilds a database from before it.
function beforeGoalKickMigration(db) {
  for (const column of ['goal_kicks', 'throw_ins', 'goal_kicks_captured_at']) {
    db.exec(`ALTER TABLE football_match_team_stats DROP COLUMN ${column}`);
  }
  return db;
}

function importMatch(db, {seasonLabel, eventId = 'ev-1', date = '2026-12-05'}) {
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel,
    matches: [{sourceMatchId: eventId, date, kickoffTime: `${date}T15:00:00.000Z`, status: 'finished',
      home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 2}, away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 1}, lines: []}],
  }, {now: NOW});
  return db.prepare('SELECT id, home_team_id AS homeTeamId, away_team_id AS awayTeamId FROM football_matches ORDER BY match_date DESC LIMIT 1').get();
}

const stats = (home, away) => ({home: {corners: 5, ...home}, away: {corners: 4, ...away}});
const write = (db, match, source, teamStats) => writeMatchTeamStats(db, {
  matchId: match.id, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId, source, teamStats,
});
const feed = (kicks, throwIns) => async () => ({ok: true, status: 200, text: async () => [
  'SE÷Match', '~SD÷16¬SG÷Corner kicks¬SH÷5¬SI÷4',
  `~SD÷20¬SG÷Goal kicks¬SH÷${kicks[0]}¬SI÷${kicks[1]}`, `~SD÷18¬SG÷Throw ins¬SH÷${throwIns[0]}¬SI÷${throwIns[1]}`,
].join('')});

test('migration 033 adds nullable, non-negative goal kick and throw-in columns', () => {
  const db = openDb(':memory:');
  const names = db.prepare('PRAGMA table_info(football_match_team_stats)').all().map(c => c.name);
  assert.ok(names.includes('goal_kicks') && names.includes('throw_ins'));
  const match = importMatch(db, {seasonLabel: '2026/27'});
  assert.throws(() => db.prepare("INSERT INTO football_match_team_stats (match_id, team_id, source, goal_kicks) VALUES (?, ?, 'x', -1)")
    .run(match.id, match.homeTeamId), /CHECK/);
  db.close();
});

test('without the migration, the writer still stores the existing team stats and ignores the new fields', () => {
  const db = beforeGoalKickMigration(openDb(':memory:'));
  const match = importMatch(db, {seasonLabel: '2026/27'});
  assert.equal(write(db, match, 'flashscore', stats({goalKicks: 14}, {goalKicks: 7})), 2);
  const corners = db.prepare('SELECT corners FROM football_match_team_stats').all().map(r => r.corners).sort();
  assert.deepEqual(corners, [4, 5]);
  db.close();
});

test('with the migration, goal kicks and throw-ins are stored, and a missing value stays NULL', () => {
  const db = openDb(':memory:');
  const match = importMatch(db, {seasonLabel: '2026/27'});
  write(db, match, 'flashscore', stats({goalKicks: 14, throwIns: 12}, {goalKicks: 7, throwIns: 16}));
  const read = source => db.prepare('SELECT team_id AS t, goal_kicks AS gk, throw_ins AS ti FROM football_match_team_stats WHERE source = ?').all(source)
    .map(r => ({...r})).sort((a, b) => a.gk - b.gk);
  assert.deepEqual(read('flashscore').map(r => [r.gk, r.ti]), [[7, 16], [14, 12]]);

  // A later feed without the labels must not erase or zero what is stored.
  write(db, match, 'flashscore', stats({goalKicks: null, throwIns: null}, {goalKicks: null, throwIns: null}));
  assert.deepEqual(read('flashscore').map(r => [r.gk, r.ti]), [[7, 16], [14, 12]]);

  // A different source that does not report them stores NULL, not 0.
  write(db, match, 'fbref', stats({}, {}));
  assert.ok(read('fbref').every(r => r.gk === null && r.ti === null));
  db.close();
});

test('a migration applied while the process is running is picked up by the next write', () => {
  const db = beforeGoalKickMigration(openDb(':memory:'));
  const match = importMatch(db, {seasonLabel: '2026/27'});
  write(db, match, 'flashscore', stats({goalKicks: 14}, {goalKicks: 7}));
  db.exec(MIGRATION);
  write(db, match, 'flashscore', stats({goalKicks: 14, throwIns: 12}, {goalKicks: 7, throwIns: 16}));
  const stored = db.prepare('SELECT goal_kicks AS gk FROM football_match_team_stats').all().map(r => r.gk).sort((a, b) => a - b);
  assert.deepEqual(stored, [7, 14]);
  db.close();
});

test('the goal-kick backfill does nothing until the migration has been applied', async () => {
  const db = beforeGoalKickMigration(openDb(':memory:'));
  importMatch(db, {seasonLabel: '2026/27'});
  const result = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, fetchImpl: feed([14, 7], [12, 16])});
  assert.equal(result.targets, 0);
  assert.match(result.skipped, /no goal_kicks column/);
  db.close();
});

test('the goal-kick backfill fetches 2026/27 matches that lack goal kicks and never asks older seasons', async () => {
  const db = openDb(':memory:');
  importMatch(db, {seasonLabel: '2025/26', eventId: 'ev-old', date: '2026-01-10'});
  const current = importMatch(db, {seasonLabel: '2026/27', eventId: 'ev-new', date: '2026-12-05'});
  const requested = [];
  const fetchImpl = async url => { requested.push(url); return feed([14, 7], [12, 16])(); };
  const first = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, fetchImpl});
  assert.equal(first.targets, 1);
  assert.equal(first.rowsWritten, 2);
  assert.ok(requested.length === 1 && requested[0].includes('ev-new'), requested.join());
  const stored = db.prepare('SELECT goal_kicks AS gk FROM football_match_team_stats WHERE match_id = ?').all(current.id).map(r => r.gk).sort((a, b) => a - b);
  assert.deepEqual(stored, [7, 14]);
  // Already captured, so a second run has nothing to fetch.
  const second = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, fetchImpl});
  assert.equal(second.targets, 0);
  db.close();
});

test('a limited goal-kick backfill progresses past matches whose feed omits the label', async () => {
  const db = openDb(':memory:');
  const first = importMatch(db, {seasonLabel: '2026/27', eventId: 'ev-a', date: '2026-12-05'});
  importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
    matches: [{sourceMatchId: 'ev-b', date: '2026-12-04', kickoffTime: '2026-12-04T15:00:00.000Z', status: 'finished',
      home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 1}, away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 1}, lines: []}]}, {now: NOW});
  const noLabel = async () => ({ok: true, status: 200, text: async () => 'SE÷Match~SD÷16¬SG÷Corner kicks¬SH÷5¬SI÷4'});
  const batch1 = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, limit: 1, fetchImpl: noLabel});
  assert.equal(batch1.targets, 1);
  assert.ok(batch1.nextCursor);
  // Both matches are still unreported, but the cursor moves the next batch on to the older one.
  const batch2 = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, limit: 1, fetchImpl: noLabel, cursor: batch1.nextCursor});
  assert.equal(batch2.targets, 1);
  assert.notEqual(batch2.nextCursor.matchId, batch1.nextCursor.matchId);
  const batch3 = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, limit: 1, fetchImpl: noLabel, cursor: batch2.nextCursor});
  assert.equal(batch3.targets, 0);
  assert.equal(batch3.nextCursor, null);
  assert.ok(first.id);
  db.close();
});

test('a match with a goal-kick value for only one team is still a backfill target', async () => {
  const db = openDb(':memory:');
  const match = importMatch(db, {seasonLabel: '2026/27'});
  write(db, match, 'flashscore', stats({goalKicks: 14}, {goalKicks: null}));
  const result = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, fetchImpl: feed([14, 7], [12, 16])});
  assert.equal(result.targets, 1);
  const stored = db.prepare('SELECT goal_kicks AS gk FROM football_match_team_stats').all().map(r => r.gk).sort((a, b) => a - b);
  assert.deepEqual(stored, [7, 14]);
  db.close();
});

test('the backfill cursor does not move past a failed fetch', async () => {
  const db = openDb(':memory:');
  importMatch(db, {seasonLabel: '2026/27', eventId: 'ev-a', date: '2026-12-05'});
  for (const [id, date] of [['ev-b', '2026-12-04'], ['ev-c', '2026-12-03']]) {
    importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
      matches: [{sourceMatchId: id, date, kickoffTime: `${date}T15:00:00.000Z`, status: 'finished',
        home: {sourceTeamId: 'fs-home', name: 'Home FC', score: 1}, away: {sourceTeamId: 'fs-away', name: 'Away FC', score: 1}, lines: []}]}, {now: NOW});
  }
  // ev-a succeeds, ev-b fails, ev-c succeeds.
  const flaky = async url => {
    if (url.includes('ev-b')) throw new Error('network blip');
    return feed([14, 7], [12, 16])();
  };
  const batch = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, concurrency: 1, fetchImpl: flaky});
  assert.equal(batch.targets, 3);
  assert.deepEqual(batch.failed.map(f => f.eventId), ['ev-b']);
  // The cursor stops right after ev-a so the next batch starts at the failed ev-b.
  const retry = await backfillFlashscoreTeamStats(db, {missingGoalKicks: true, onlyQuoted: false, concurrency: 1,
    fetchImpl: feed([3, 4], [5, 6]), cursor: batch.nextCursor});
  assert.equal(retry.targets, 1);
  assert.deepEqual(retry.failed, []);
  const stored = db.prepare("SELECT COUNT(*) AS n FROM football_match_team_stats WHERE goal_kicks IS NOT NULL").get().n;
  assert.equal(stored, 6);
  db.close();
});

test('the goal kick capture time is set when a value is first stored or changes, and stays NULL without a value', () => {
  const db = openDb(':memory:');
  const match = importMatch(db, {seasonLabel: '2026/27'});
  const at = () => db.prepare('SELECT goal_kicks_captured_at AS c FROM football_match_team_stats WHERE source = ? ORDER BY goal_kicks').all('flashscore').map(r => r.c);
  const put = (goalKicks, capturedAt) => writeMatchTeamStats(db, {matchId: match.id, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId,
    source: 'flashscore', capturedAt, teamStats: stats({goalKicks: goalKicks[0]}, {goalKicks: goalKicks[1]})});

  put([null, null], '2026-12-01T00:00:00.000Z');
  assert.deepEqual(at(), [null, null]);
  put([14, 7], '2026-12-02T00:00:00.000Z');
  assert.deepEqual(at(), ['2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z']);
  // Rewriting the same value later does not make it look newer.
  put([14, 7], '2026-12-09T00:00:00.000Z');
  assert.deepEqual(at(), ['2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z']);
  // A corrected value is new information as of its capture.
  put([14, 8], '2026-12-10T00:00:00.000Z');
  // Rows are ordered by goal kicks, so the corrected away value (8) comes before the unchanged home value (14).
  assert.deepEqual(at(), ['2026-12-10T00:00:00.000Z', '2026-12-02T00:00:00.000Z']);
  db.close();
});

test('a capture-time column added after the goal kick columns is picked up by the next write', () => {
  const db = beforeGoalKickMigration(openDb(':memory:'));
  db.exec('ALTER TABLE football_match_team_stats ADD COLUMN goal_kicks INTEGER');
  db.exec('ALTER TABLE football_match_team_stats ADD COLUMN throw_ins INTEGER');
  const match = importMatch(db, {seasonLabel: '2026/27'});
  const put = capturedAt => writeMatchTeamStats(db, {matchId: match.id, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId,
    source: 'flashscore', capturedAt, teamStats: stats({goalKicks: 14}, {goalKicks: 7})});
  put('2026-12-01T00:00:00.000Z');
  assert.deepEqual(db.prepare('PRAGMA table_info(football_match_team_stats)').all().map(c => c.name).filter(n => n === 'goal_kicks_captured_at'), []);
  db.exec('ALTER TABLE football_match_team_stats ADD COLUMN goal_kicks_captured_at TEXT');
  // The value is unchanged, so the first write after the column appears has nothing to stamp; a changed value does.
  writeMatchTeamStats(db, {matchId: match.id, homeTeamId: match.homeTeamId, awayTeamId: match.awayTeamId, source: 'flashscore',
    capturedAt: '2026-12-02T00:00:00.000Z', teamStats: stats({goalKicks: 15}, {goalKicks: 7})});
  const stamped = db.prepare('SELECT goal_kicks AS gk, goal_kicks_captured_at AS c FROM football_match_team_stats ORDER BY goal_kicks').all().map(r => ({...r}));
  assert.deepEqual(stamped, [{gk: 7, c: null}, {gk: 15, c: '2026-12-02T00:00:00.000Z'}]);
  db.close();
});
