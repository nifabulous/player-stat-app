'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {normalCdf} = require('../server/prediction-core');
const {runPropBacktest, scoreSide, pickPerGame, summarize} = require('../server/prop-screen');
const {parseArgs} = require('../server/run-prop-backtest');

const TIP = '2026-12-11T00:00:00.000Z';
const EARLY = '2026-12-10T17:00:00.000Z';
const LATE = '2026-12-10T22:00:00.000Z';
const AFTER = '2026-12-11T00:10:00.000Z';

function fixture() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES
      ('home', 'basketball', 'NBA', 'Home Club', 1), ('away', 'basketball', 'NBA', 'Away Club', 1);
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at)
      VALUES ('g1', 'basketball', 'NBA', '2026/27', '${TIP}', 'final', 'home', 'away', 'fixture', '${TIP}');
  `);
  for (const id of ['hot', 'warm', 'cold', 'sat']) {
    db.prepare('INSERT INTO canonical_players (id, sport, display_name, created_at) VALUES (?, ?, ?, ?)')
      .run(id, 'basketball', `Player ${id}`, EARLY);
  }
  return db;
}

function addRun(db, id, cutoff) {
  db.prepare(`INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json)
    VALUES (?, 'basketball', 'NBA', '2026/27', 'rolling-form', '7', 1, ?, ?, 'succeeded', '{}')`).run(id, cutoff, cutoff);
}

function addPrediction(db, {run, player, cutoff, estimate, recent, actual, usageFactor = 1, minutes = 34, status = 'unknown', playProbability = 1}) {
  const feature = {availability: {effectiveStatus: status}, playProbability, teammateAbsence: {usageFactor}, recent: recent.map(points => ({points}))};
  db.prepare(`INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at,
      feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at)
    VALUES (?, ?, 'g1', ?, ?, ?, ?, ?, ?, '{}', ?, ?)`)
    .run(`${run}:${player}`, run, player, cutoff, cutoff, JSON.stringify(feature), JSON.stringify({estimate: minutes}),
      JSON.stringify({points: {estimate, deviation: 5}}), JSON.stringify(actual), AFTER);
}

function addLine(db, {player, line, over, under, capturedAt, provider = 'stake-sportsbook', importedAt = capturedAt, product}) {
  db.prepare(`INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, scope, market, line, over_odds, under_odds, payload_json, imported_at)
    VALUES (?, ?, ?, 'g1', ?, 'player', 'points', ?, ?, ?, ?, ?)`)
    .run(`${provider}:${player}:${capturedAt}:${line}`, provider, capturedAt, player, line, over, under,
      JSON.stringify({product}), importedAt);
}

// hot clears the market on model and history, warm only mildly, cold not at all, sat did not play.
function slate() {
  const db = fixture();
  addRun(db, 'pre', EARLY);
  addRun(db, 'post', AFTER);
  const nines = [30, 30, 30, 30, 30, 30, 30, 30, 30, 10];
  addPrediction(db, {run: 'pre', player: 'hot', cutoff: EARLY, estimate: 28, recent: nines, actual: {points: 31}});
  addPrediction(db, {run: 'post', player: 'hot', cutoff: AFTER, estimate: 5, recent: nines, actual: {points: 31}});
  const sixes = [22, 22, 22, 22, 22, 22, 15, 15, 15, 15];
  addPrediction(db, {run: 'pre', player: 'warm', cutoff: EARLY, estimate: 21, recent: sixes, actual: {points: 12}});
  const low = [18, 18, 18, 18, 18, 18, 18, 18, 18, 18];
  addPrediction(db, {run: 'pre', player: 'cold', cutoff: EARLY, estimate: 18, recent: low, actual: {points: 25}, usageFactor: 1.1});
  addPrediction(db, {run: 'pre', player: 'sat', cutoff: EARLY, estimate: 28, recent: nines, actual: {played: false}});
  addLine(db, {player: 'hot', line: 18.5, over: 1.9, under: 1.9, capturedAt: '2026-12-10T12:00:00.000Z'});
  addLine(db, {player: 'hot', line: 20.5, over: 1.9, under: 1.9, capturedAt: EARLY});
  addLine(db, {player: 'hot', line: 40.5, over: 1.9, under: 1.9, capturedAt: AFTER});
  addLine(db, {player: 'warm', line: 19.5, over: 1.9, under: 1.9, capturedAt: EARLY});
  addLine(db, {player: 'cold', line: 20.5, over: 1.9, under: 1.9, capturedAt: EARLY});
  addLine(db, {player: 'sat', line: 20.5, over: 1.9, under: 1.9, capturedAt: EARLY});
  return db;
}

test('uses only the line and forecast that existed before the decision time', () => {
  const db = slate();
  const {candidates} = runPropBacktest(db, {side: 'over'});
  const hot = candidates.find(item => item.playerId === 'hot');
  assert.equal(hot.line, 20.5);
  assert.equal(hot.estimate, 28);
  db.close();
});

test('breaks equal cutoffs by generation time, then run, whatever order the rows come in', () => {
  const recent = [30, 30, 30, 30, 30, 30, 30, 30, 30, 10];
  for (const order of [['old', 'new-a', 'new-b'], ['new-b', 'new-a', 'old']]) {
    const db = fixture();
    const runs = {old: [27, '2026-12-10T17:00:00.000Z'], 'new-a': [28, '2026-12-10T18:00:00.000Z'],
      'new-b': [29, '2026-12-10T18:00:00.000Z']};
    for (const run of order) {
      const [estimate, generated] = runs[run];
      addRun(db, run, EARLY);
      addPrediction(db, {run, player: 'hot', cutoff: EARLY, estimate, recent, actual: {points: 31}});
      db.prepare('UPDATE player_predictions SET generated_at = ? WHERE run_id = ?').run(generated, run);
    }
    addLine(db, {player: 'hot', line: 20.5, over: 1.9, under: 1.9, capturedAt: EARLY});
    assert.equal(runPropBacktest(db, {side: 'over'}).candidates[0].estimate, 29, order.join());
    db.close();
  }
});

test('breaks tied prices and tied picks the same way whatever order they come in', () => {
  for (const lines of [[19.5, 21.5], [21.5, 19.5]]) {
    const db = slate();
    for (const line of lines) addLine(db, {player: 'hot', line, over: 1.9, under: 1.9, capturedAt: LATE});
    assert.equal(runPropBacktest(db, {side: 'over'}).candidates.find(item => item.playerId === 'hot').line, 19.5);
    db.close();
  }
  const tied = ['b', 'a'].map(playerId => ({gameId: 'g1', playerId, market: 'points', tier: 'A', expectedValue: 0.1}));
  assert.equal(pickPerGame(tied, {perGame: 1})[0].playerId, 'a');
});

test('leaves out a price stored after the decision time unless late imports are asked for', () => {
  const db = slate();
  addLine(db, {player: 'hot', line: 22.5, over: 1.9, under: 1.9, capturedAt: LATE, importedAt: AFTER});
  const hot = result => result.candidates.find(item => item.playerId === 'hot').line;
  const strict = runPropBacktest(db, {side: 'over'});
  assert.equal(hot(strict), 20.5);
  assert.equal(strict.lateRows, 1);
  assert.equal(hot(runPropBacktest(db, {side: 'over', lateImports: true})), 22.5);
  db.close();
});

test('never mixes verified standalone prices with SGM or unspecified ones', () => {
  const db = slate();
  addLine(db, {player: 'warm', line: 17.5, over: 1.9, under: 1.9, capturedAt: EARLY, product: 'standalone'});
  addLine(db, {player: 'warm', line: 25.5, over: 1.9, under: 1.9, capturedAt: LATE, product: 'sgm'});
  const lines = options => runPropBacktest(db, {side: 'over', ...options}).candidates
    .filter(item => item.playerId === 'warm').map(item => item.line);
  assert.deepEqual(lines(), [25.5]);
  assert.deepEqual(lines({quotes: 'standalone'}), [17.5]);
  db.close();
});

test('a standalone price recorded later does not change an earlier result', () => {
  const db = slate();
  const before = runPropBacktest(db, {side: 'over'});
  addLine(db, {player: 'warm', line: 17.5, over: 1.9, under: 1.9, capturedAt: AFTER, product: 'standalone'});
  assert.deepEqual(runPropBacktest(db, {side: 'over'}), before);
  assert.equal(before.options.quotes, 'not-standalone');
  assert.equal(runPropBacktest(db, {side: 'over', provider: 'sportybet'}).options.quotes, 'standalone');
  db.close();
});

test('lines-as-of ignores later captures', () => {
  const db = slate();
  const {candidates} = runPropBacktest(db, {side: 'over', linesAsOf: '2026-12-10T12:00:00.000Z'});
  assert.deepEqual(candidates.map(item => [item.playerId, item.line]), [['hot', 18.5]]);
  db.close();
});

test('lines-as-of does not loosen the age limit, which is measured at the decision time', () => {
  const db = slate();
  const options = {side: 'over', linesAsOf: '2026-12-10T12:00:00.000Z', maxAgeHours: 6};
  assert.deepEqual(runPropBacktest(db, options).candidates, []);
  db.close();
});

test('treats an exact hit on a whole-number line as a push on both sides', () => {
  const base = {line: 20, marketProbability: 0.5, minutes: 34, estimate: 20, deviation: 5, hits: 4, decided: 8};
  for (const side of ['over', 'under']) {
    const scored = scoreSide({...base, side});
    assert.ok(Math.abs(scored.modelProbability - 0.5) < 0.001, `${side} ${scored.modelProbability}`);
    assert.ok(Math.abs(scored.pushProbability - 0.0797) < 0.001);
    assert.equal(scored.historyProbability, 0.5);
  }
  assert.equal(scoreSide({...base, side: 'over', line: 20.5}).pushProbability, 0);
});

test('scores a side and assigns the strict tier only when model and history both clear the market', () => {
  const base = {side: 'over', line: 20.5, marketProbability: 0.5, minutes: 34, deviation: 5};
  assert.equal(scoreSide({...base, estimate: 28, hits: 9}).tier, 'A');
  assert.equal(scoreSide({...base, estimate: 22, hits: 5}).tier, 'B');
  assert.equal(scoreSide({...base, estimate: 18, hits: 3}).tier, 'C');
  assert.equal(scoreSide({...base, estimate: 28, hits: 9, minutes: 26}).tier, 'B');
});

test('picks distinct players per game, strict tier first, and grades wins, losses and voids', () => {
  const db = slate();
  const result = runPropBacktest(db, {side: 'over', perGame: 4});
  const byPlayer = Object.fromEntries(result.picks.map(item => [item.playerId, item]));
  assert.equal(result.picks[0].tier, 'A');
  assert.equal(byPlayer.hot.status, 'won');
  assert.equal(byPlayer.warm.status, 'lost');
  assert.equal(byPlayer.sat.status, 'void');
  assert.equal(result.summary.picks.wins, 2);
  assert.equal(result.summary.picks.settled, 3);
  assert.equal(result.summary.picks.voids, 1);
  assert.equal(result.summary.picks.roi, 0.267);
  assert.equal(runPropBacktest(db, {side: 'over', perGame: 1}).picks.length, 1);
  db.close();
});

test('a missing box score does not change who gets picked', () => {
  const db = slate();
  const before = runPropBacktest(db, {side: 'over', perGame: 1}).picks[0];
  db.prepare("UPDATE player_predictions SET actual_json = NULL WHERE player_id = 'hot'").run();
  const result = runPropBacktest(db, {side: 'over', perGame: 1});
  assert.equal(result.picks[0].playerId, before.playerId);
  assert.equal(result.picks[0].status, 'unsettled');
  assert.equal(result.summary.picks.unsettled, 1);
  assert.equal(result.summary.picks.settled, 0);
  db.close();
});

test('splits an off-centre forecast into win, loss and push around a whole-number line', () => {
  // Counts are whole, so Over 20 means 21 or more and Under 20 means 19 or fewer of a continuity-corrected normal.
  const over = 1 - normalCdf((20.5 - 24) / 5);
  const under = normalCdf((19.5 - 24) / 5);
  const base = {line: 20, marketProbability: 0.5, minutes: 34, estimate: 24, deviation: 5, hits: 6};
  const scored = scoreSide({...base, side: 'over'});
  assert.ok(Math.abs(scored.modelProbability - over / (over + under)) < 0.001);
  assert.ok(Math.abs(scored.pushProbability - (1 - over - under)) < 0.001);
  assert.ok(Math.abs(scored.modelProbability + scoreSide({...base, side: 'under'}).modelProbability - 1) < 0.001);
});

test('needs a recorded play probability and an estimate that matches the recent average', () => {
  const db = fixture();
  addRun(db, 'pre', EARLY);
  const recent = [30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
  addPrediction(db, {run: 'pre', player: 'hot', cutoff: EARLY, estimate: 28, recent, actual: {points: 31}, playProbability: null});
  addPrediction(db, {run: 'pre', player: 'warm', cutoff: EARLY, estimate: 4, recent: recent.map(() => 0), actual: {points: 0}});
  for (const player of ['hot', 'warm']) addLine(db, {player, line: 2.5, over: 1.9, under: 1.9, capturedAt: EARLY});
  assert.deepEqual(runPropBacktest(db, {side: 'over'}).candidates, []);
  db.close();
});

test('skips Unders when a teammate absence raises usage', () => {
  const db = slate();
  const {candidates} = runPropBacktest(db, {side: 'under'});
  assert.equal(candidates.some(item => item.playerId === 'cold'), false);
  assert.equal(candidates.some(item => item.playerId === 'warm'), true);
  db.close();
});

test('summary excludes pushes and voids from hit rate and reports an interval', () => {
  const summary = summarize([
    {status: 'won', profit: 0.9, probability: 0.6}, {status: 'lost', profit: -1, probability: 0.6},
    {status: 'push', profit: 0, probability: 0.6}, {status: 'void', profit: 0, probability: 0.6},
  ]);
  assert.equal(summary.settled, 2);
  assert.equal(summary.hitRate, 0.5);
  assert.equal(summary.expectedWins, 1.2);
  assert.ok(summary.interval[0] < 0.5 && summary.interval[1] > 0.5);
  assert.equal(summary.roi, -0.033);
  assert.equal(summarize([{status: 'push', profit: 0, probability: 0.6}]).roi, 0);
  assert.equal(summarize([{status: 'void', profit: 0, probability: 0.6}]).roi, null);
  assert.deepEqual(pickPerGame([], {perGame: 2}), []);
});

test('command line options are validated', () => {
  assert.equal(parseArgs(['--side', 'under', '--per-game', '3', '--lead-minutes', '0']).perGame, 3);
  assert.equal(parseArgs(['--include-late-imports']).lateImports, true);
  assert.throws(() => parseArgs(['--side', 'sideways']), /--side/);
  assert.throws(() => parseArgs(['--quotes', 'sgm']), /--quotes/);
  assert.throws(() => parseArgs(['--side']), /--side needs a value/);
  assert.throws(() => parseArgs(['--from', '--picks']), /--from needs a value/);
  assert.throws(() => parseArgs(['--from', 'yesterday']), /--from/);
  assert.throws(() => parseArgs(['--per-game', '0']), /--per-game/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
});
