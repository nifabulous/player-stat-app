'use strict';

// F01 finding 15: clubs stored twice must merge into one without losing lines, predictions, prices or links.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {DUPLICATE_CLUB_MERGES, SOURCE_SCORE_CORRECTIONS, planTeamMerges, applyTeamMergesAtomically} = require('../server/football-team-merge');

const MERGES = [{keep: 'Alpha Club', drop: 'Alpha', country: 'Testland', dropCountry: 'Testland'}];
const ROUNDS = 16;

function addDay(date, days) {
  return new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
}

// Two clubs for one real club. "Alpha" holds a Flashscore copy of every fixture, "Alpha Club" an FBref copy.
function seed(db, {drift = 0, scoreMismatch = false} = {}) {
  db.exec(`INSERT INTO football_competitions (id, name, country, kind) VALUES ('test-league', 'Test League', 'Testland', 'league');
    INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'test-league', '2026/27', 'split');
    INSERT INTO football_teams (id, name, country) VALUES ('ft_keep', 'Alpha Club', 'Testland'), ('ft_drop', 'Alpha', 'Testland');
    INSERT INTO football_players (id, display_name) VALUES ('fp_1', 'Player One');
    INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, source_name, linked_at)
      VALUES ('fbref', 'team', 'fb-alpha', 'ft_keep', 'exact', 'Alpha Club', '2026-01-01T00:00:00.000Z'),
             ('flashscore', 'team', 'fs-alpha', 'ft_drop', 'exact', 'Alpha', '2026-01-01T00:00:00.000Z');
    INSERT INTO football_team_aliases (competition_id, source, source_team_id, entity_team_id, confidence, created_at)
      VALUES ('test-league', 'flashscore', 'fs-alpha', 'ft_drop', 'exact', '2026-01-01T00:00:00.000Z');`);
  const insertTeam = db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)');
  const insertMatch = db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score,
      score_source, lines_source) VALUES (?, 1000001, ?, ?, ?, 'finished', ?, ?, ?, ?)`);
  const insertSource = db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, season_id, season_label, match_date,
      home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, home_score, away_score, status)
    VALUES (?, ?, ?, 1000001, '2026/27', ?, ?, ?, ?, ?, ?, ?, 'finished')`);
  for (let i = 0; i < ROUNDS; i++) {
    insertTeam.run(`ft_opp${i}`, `Opponent ${i}`, 'Testland');
    for (const [leg, home] of [[0, true], [1, false]]) {
      const date = addDay('2026-08-01', i * 14 + leg * 7);
      const homeScore = (i + leg) % 4;
      const awayScore = (i * 2 + leg) % 3;
      const sides = (team) => (home ? [team, `ft_opp${i}`] : [`ft_opp${i}`, team]);
      const [keepHome, keepAway] = sides('ft_keep');
      const [dropHome, dropAway] = sides('ft_drop');
      const keepId = `fm_keep_${i}_${leg}`;
      const dropId = `fm_drop_${i}_${leg}`;
      insertMatch.run(keepId, date, keepHome, keepAway, homeScore, awayScore, 'fbref', null);
      insertMatch.run(dropId, addDay(date, drift), dropHome, dropAway, scoreMismatch ? homeScore + 1 : homeScore, awayScore, 'flashscore', 'flashscore');
      insertSource.run('fbref', `fb-${i}-${leg}`, keepId, date, home ? 'fb-alpha' : `fb-opp${i}`, home ? `fb-opp${i}` : 'fb-alpha',
        home ? 'Alpha Club' : `Opponent ${i}`, home ? `Opponent ${i}` : 'Alpha Club', homeScore, awayScore);
      insertSource.run('flashscore', `fs-${i}-${leg}`, dropId, addDay(date, drift), home ? 'fs-alpha' : `fs-opp${i}`, home ? `fs-opp${i}` : 'fs-alpha',
        home ? 'Alpha' : `Opponent ${i}`, home ? `Opponent ${i}` : 'Alpha', scoreMismatch ? homeScore + 1 : homeScore, awayScore);
      db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes, goals)
        VALUES (?, 'flashscore', 'fs-p1', 'fp_1', 'fs-alpha', 'ft_drop', 90, 1)`).run(dropId);
      db.prepare(`INSERT INTO football_match_team_stats (match_id, team_id, source, shots) VALUES (?, 'ft_drop', 'flashscore', 10)`).run(dropId);
    }
  }
}

const count = (db, sql) => db.prepare(sql).get().n;

test('every listed club pair names two different teams and none is listed twice', () => {
  const names = new Set();
  for (const merge of DUPLICATE_CLUB_MERGES) {
    assert.notEqual(merge.keep, merge.drop);
    assert.ok('country' in merge && 'dropCountry' in merge);
    for (const name of [merge.keep, merge.drop]) {
      assert.ok(!names.has(name), `${name} is listed twice`);
      names.add(name);
    }
  }
});

test('every listed score correction changes a score and says why', () => {
  for (const correction of SOURCE_SCORE_CORRECTIONS) {
    assert.notDeepEqual(correction.from, correction.to);
    assert.ok(correction.source && correction.sourceMatchId && correction.reason.length > 20);
  }
});

test('a duplicate club is merged and no line, stat, link or price is lost', () => {
  const db = openDb(':memory:');
  seed(db);
  db.exec(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status)
      VALUES ('run1', 'test-league', '2026/27', 'm', '1', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', 1, 'succeeded');
    INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json)
      VALUES ('pred1', 'run1', 'fm_drop_0_0', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', '{}', '{}');`);
  const lines = count(db, 'SELECT COUNT(*) AS n FROM football_player_lines');
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].status, 'ready');
  assert.equal(plan[0].twins, ROUNDS * 2);

  const result = applyTeamMergesAtomically(db, MERGES);
  assert.equal(result.merged[0].mergedMatches, ROUNDS * 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 2);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_source_matches'), ROUNDS * 4);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_source_matches WHERE match_id IS NULL'), 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_player_lines'), lines);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_player_lines WHERE team_id = 'ft_keep'"), lines);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_match_team_stats WHERE team_id = 'ft_keep'"), ROUNDS * 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_source_ids WHERE kind = 'team' AND entity_id = 'ft_keep'"), 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_team_aliases WHERE entity_team_id = 'ft_keep'"), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM (SELECT 1 FROM football_matches GROUP BY season_id, match_date, home_team_id, away_team_id HAVING COUNT(*) > 1)'), 0);
  // The prediction keeps its row, id and timestamps and now sits on the surviving match.
  const prediction = db.prepare('SELECT match_id AS matchId, generated_at AS generatedAt FROM football_predictions WHERE id = \'pred1\'').get();
  assert.equal(prediction.generatedAt, '2026-07-01T00:00:00.000Z');
  assert.equal(count(db, `SELECT COUNT(*) AS n FROM football_matches WHERE id = '${prediction.matchId}'`), 1);
  // Lines from the Flashscore copy are selected for the merged match.
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_matches WHERE lines_source = 'flashscore'"), ROUNDS * 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});

test('twin matches a day apart are merged too', () => {
  const db = openDb(':memory:');
  seed(db, {drift: 1});
  const result = applyTeamMergesAtomically(db, MERGES);
  assert.equal(result.merged[0].mergedMatches, ROUNDS * 2);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 2);
  db.close();
});

test('running the merge again changes nothing', () => {
  const db = openDb(':memory:');
  seed(db);
  applyTeamMergesAtomically(db, MERGES);
  const before = count(db, 'SELECT COUNT(*) AS n FROM football_matches');
  const again = applyTeamMergesAtomically(db, MERGES);
  assert.deepEqual(again.merged, []);
  assert.deepEqual(again.skipped, ['Alpha']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), before);
  db.close();
});

test('a pair whose matches do not twin up is blocked and nothing is changed', () => {
  const db = openDb(':memory:');
  seed(db, {scoreMismatch: true});
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].status, 'blocked');
  assert.match(plan[0].problems.join(' '), /twinned/);
  assert.throws(() => applyTeamMergesAtomically(db, MERGES), /nothing was changed/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 4);
  db.close();
});

test('a reviewed score correction lets a blocked pair merge, and the dry run already shows it', () => {
  const db = openDb(':memory:');
  seed(db, {scoreMismatch: true});
  // Every Flashscore copy carries one goal too many for the home side; correct each from its stored score.
  const corrections = db.prepare("SELECT source_match_id AS id, home_score AS home, away_score AS away FROM football_source_matches WHERE source = 'flashscore'")
    .all().map(row => ({source: 'flashscore', sourceMatchId: row.id, from: [row.home, row.away], to: [row.home - 1, row.away], reason: 'test'}));
  assert.equal(planTeamMerges(db, MERGES, {corrections: []})[0].status, 'blocked');
  assert.equal(planTeamMerges(db, MERGES, {corrections})[0].status, 'ready');
  // Planning reads only: nothing has been corrected yet.
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_source_matches WHERE source = 'flashscore' AND source_match_id = 'fs-0-0' AND home_score = 1"), 1);
  const result = applyTeamMergesAtomically(db, MERGES, {corrections});
  assert.equal(result.scoreCorrections.length, ROUNDS * 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 0);
  db.close();
});

test('a correction whose stored score has changed is not applied, and a blocked merge rolls corrections back', () => {
  const db = openDb(':memory:');
  seed(db, {scoreMismatch: true});
  const one = [{source: 'flashscore', sourceMatchId: 'fs-0-0', from: [1, 0], to: [0, 0], reason: 'test'}];
  const stale = [{source: 'flashscore', sourceMatchId: 'fs-0-0', from: [7, 7], to: [0, 0], reason: 'test'}];
  assert.equal(planTeamMerges(db, MERGES, {corrections: stale})[0].status, 'blocked');
  // One correction is not enough to unblock the pair, so the merge fails and the correction is rolled back with it.
  assert.throws(() => applyTeamMergesAtomically(db, MERGES, {corrections: one}), /nothing was changed/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_source_matches WHERE source_match_id = 'fs-0-0' AND home_score = 1"), 1);
  db.close();
});

test('a correction to a source that does not decide the shown score changes nothing in the dry run or the apply', () => {
  const db = openDb(':memory:');
  seed(db, {scoreMismatch: true});
  // Each Flashscore copy also gets a higher-priority FBref row with the same wrong score; correcting only the
  // Flashscore rows leaves the shown score with FBref, so the pair stays blocked in both the plan and the apply.
  const rows = db.prepare("SELECT source_match_id AS id, match_id AS matchId, match_date AS date, home_score AS home, away_score AS away FROM football_source_matches WHERE source = 'flashscore'").all();
  for (const row of rows) {
    db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, season_id, season_label, match_date,
        home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, home_score, away_score, status)
      VALUES ('fbref', ?, ?, 1000001, '2026/27', ?, 'x', 'y', 'X', 'Y', ?, ?, 'finished')`).run(`fbx-${row.id}`, row.matchId, row.date, row.home, row.away);
  }
  const corrections = rows.map(row => ({source: 'flashscore', sourceMatchId: row.id, from: [row.home, row.away], to: [row.home - 1, row.away], reason: 'test'}));
  assert.equal(planTeamMerges(db, MERGES, {corrections})[0].status, 'blocked');
  assert.throws(() => applyTeamMergesAtomically(db, MERGES, {corrections}), /nothing was changed/);
  db.close();
});

test('two clubs that carry an id from the same source are blocked', () => {
  const db = openDb(':memory:');
  seed(db);
  db.prepare(`INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, source_name, linked_at)
    VALUES ('flashscore', 'team', 'fs-alpha-club', 'ft_keep', 'exact', 'Alpha Club', '2026-01-01T00:00:00.000Z')`).run();
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].status, 'blocked');
  assert.match(plan[0].problems.join(' '), /source id/);
  db.close();
});

test('a prediction collision rolls the whole merge back instead of dropping a prediction', () => {
  const db = openDb(':memory:');
  seed(db);
  db.exec(`INSERT INTO football_prediction_runs (id, competition_id, season_label, model_name, model_version, generated_at, cutoff_at, horizon, status)
      VALUES ('run1', 'test-league', '2026/27', 'm', '1', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', 1, 'succeeded');
    INSERT INTO football_predictions (id, run_id, match_id, generated_at, cutoff_at, feature_json, forecast_json)
      VALUES ('pred-a', 'run1', 'fm_drop_0_0', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', '{}', '{}'),
             ('pred-b', 'run1', 'fm_keep_0_0', '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', '{}', '{}');`);
  assert.throws(() => applyTeamMergesAtomically(db, MERGES), /UNIQUE|constraint/i);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_predictions'), 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 4);
  db.close();
});

test('a match with two possible twins is ambiguous: it is not counted as evidence and blocks the pair', () => {
  const db = openDb(':memory:');
  seed(db);
  // A second surviving-club match with the same side, score and date as fm_drop_0_0's twin.
  const twin = db.prepare("SELECT match_date AS d, home_team_id AS h, away_team_id AS a, home_score AS hs, away_score AS aws FROM football_matches WHERE id = 'fm_keep_0_0'").get();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score)
    VALUES ('fm_keep_extra', 1000001, ?, ?, ?, 'finished', ?, ?)`).run(addDay(twin.d, 1), twin.h, twin.a, twin.hs, twin.aws);
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].status, 'blocked');
  assert.match(plan[0].problems.join(' '), /several possible twins/);
  assert.throws(() => applyTeamMergesAtomically(db, MERGES), /nothing was changed/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 1);
  db.close();
});

test('a nearby match of the same club is left alone, never collapsed into a twin', () => {
  const db = openDb(':memory:');
  seed(db);
  // A distinct finished fixture of the surviving club on the same sides, one day after a twin pair, with another score.
  const twin = db.prepare("SELECT match_date AS d, home_team_id AS h, away_team_id AS a FROM football_matches WHERE id = 'fm_keep_0_0'").get();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score)
    VALUES ('fm_keep_neighbour', 1000001, ?, ?, ?, 'finished', 9, 9)`).run(addDay(twin.d, 1), twin.h, twin.a);
  const result = applyTeamMergesAtomically(db, MERGES);
  assert.equal(result.merged[0].mergedMatches, ROUNDS * 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_matches WHERE id = 'fm_keep_neighbour'"), 1);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 2 + 1);
  db.close();
});

test('an unscored neighbour that could be either twin blocks the pair', () => {
  const db = openDb(':memory:');
  seed(db);
  const twin = db.prepare("SELECT match_date AS d, home_team_id AS h, away_team_id AS a FROM football_matches WHERE id = 'fm_keep_0_0'").get();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status)
    VALUES ('fm_keep_chain', 1000001, ?, ?, ?, 'scheduled')`).run(addDay(twin.d, 1), twin.h, twin.a);
  assert.equal(planTeamMerges(db, MERGES)[0].status, 'blocked');
  assert.throws(() => applyTeamMergesAtomically(db, MERGES), /nothing was changed/);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM football_matches'), ROUNDS * 4 + 1);
  db.close();
});

test('a surviving club with no country takes the duplicate club country', () => {
  const db = openDb(':memory:');
  seed(db);
  db.prepare("UPDATE football_teams SET country = NULL WHERE id = 'ft_keep'").run();
  const merges = [{keep: 'Alpha Club', drop: 'Alpha', country: null, dropCountry: 'Testland'}];
  assert.equal(planTeamMerges(db, merges)[0].status, 'ready');
  applyTeamMergesAtomically(db, merges);
  assert.equal(db.prepare("SELECT country FROM football_teams WHERE id = 'ft_keep'").get().country, 'Testland');
  // Afterwards the survivor carries that country, and the pair reads as already merged, not missing.
  assert.equal(planTeamMerges(db, merges)[0].status, 'already-merged');
  assert.doesNotThrow(() => applyTeamMergesAtomically(db, merges));
  db.close();
});

test('a match of the surviving club against a different opponent is never a twin', () => {
  const db = openDb(':memory:');
  seed(db);
  // Same side, same score and one day after a twin pair, but against another club, so it is a distinct fixture.
  const twin = db.prepare("SELECT match_date AS d, home_team_id AS h, away_team_id AS a, home_score AS hs, away_score AS aws FROM football_matches WHERE id = 'fm_keep_0_0'").get();
  const [home, away] = twin.h === 'ft_keep' ? ['ft_keep', 'ft_opp1'] : ['ft_opp1', 'ft_keep'];
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score)
    VALUES ('fm_other_opponent', 1000001, ?, ?, ?, 'finished', ?, ?)`).run(addDay(twin.d, 1), home, away, twin.hs, twin.aws);
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].status, 'ready');
  const result = applyTeamMergesAtomically(db, MERGES);
  assert.equal(result.merged[0].mergedMatches, ROUNDS * 2);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_matches WHERE id = 'fm_other_opponent'"), 1);
  db.close();
});

test('a partially scored match is never evidence and never pairs', () => {
  const db = openDb(':memory:');
  seed(db);
  // Break one score field on both copies of every fixture of one opponent: 2 twins lose their evidence.
  db.prepare("UPDATE football_matches SET away_score = NULL WHERE id IN ('fm_keep_0_0', 'fm_drop_0_0')").run();
  const plan = planTeamMerges(db, MERGES);
  assert.equal(plan[0].twins, ROUNDS * 2 - 1);
  assert.equal(plan[0].status, 'ready');
  // With the first leg of the first 3 opponents broken, fewer than 30 scored twins remain.
  db.prepare("UPDATE football_matches SET away_score = NULL WHERE id LIKE 'fm_keep_%' AND CAST(substr(id, 9, instr(substr(id, 9), '_') - 1) AS INTEGER) < 3").run();
  assert.equal(planTeamMerges(db, MERGES)[0].status, 'blocked');
  db.close();
});

test('a merge that would grow an existing duplicate group is aborted even when the group count stays the same', () => {
  const db = openDb(':memory:');
  seed(db);
  // The surviving club already holds a duplicate fixture group (two matches, same date and sides) that is not a twin of the dropped club.
  const twin = db.prepare("SELECT season_id AS s, match_date AS d, home_team_id AS h, away_team_id AS a, home_score AS hs, away_score AS aws FROM football_matches WHERE id = 'fm_keep_0_0'").get();
  db.prepare(`INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status, home_score, away_score)
    VALUES ('fm_keep_dup', ?, ?, ?, ?, 'finished', ?, ?)`).run(twin.s, twin.d, twin.h, twin.a, twin.hs + 3, twin.aws + 3);
  // The dropped club's copy has a third score for the same fixture, so it pairs with neither and joins the group.
  db.prepare("UPDATE football_matches SET home_score = home_score + 5 WHERE id = 'fm_drop_0_0'").run();
  db.prepare("UPDATE football_source_matches SET home_score = home_score + 5 WHERE match_id = 'fm_drop_0_0'").run();
  assert.throws(() => applyTeamMergesAtomically(db, MERGES), /left a duplicate match group of 3/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM football_teams WHERE id = 'ft_drop'"), 1);
  db.close();
});
