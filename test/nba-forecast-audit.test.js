'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {productionAudit, usageAudit, calibrationAudit, coverageAudit} = require('../server/nba-forecast-audit');

function sample(index) {
  return {id: String(index), playerId: String(index), gameId: String(index % 5),
    cutoff: 10, recorded: 20, scheduledAt: '2026-12-11T01:00:00Z', minutes: 20,
    actual: {minutes: 25, points: 12}, usageFactor: 1.1,
    production: {points: {estimate: 10, rawEstimate: 11, calibrationAdjustment: -1, deviation: 2}},
    recent: [10,30,40].map(minutes => ({minutes, points: minutes}))};
}

test('history is deduplicated and late settlements cannot change earlier calibration', () => {
  const history = Array.from({length: 50}, (_, index) => sample(index));
  const row = {...sample(51), cutoff: 21, recorded: 30, gameId: 'new'};
  const pick = {predictionId: row.id, result: 'win', market: 'points', line: 11.5, side: 'over',
    modelProbability: 0.7, marketProbability: 0.5};
  const rows = [...history, row];
  const audit = calibrationAudit(rows, [pick]);
  assert.equal(audit.count, 1);
  assert.equal(audit.empirical.mean, 51 / 52);
  assert.equal(audit.blend.mean, 0.6);
  assert.equal(audit.market.brier, 0.25);
  const late = {...sample(100), actual: {points: 0}, recorded: 22};
  assert.deepEqual(calibrationAudit([...rows, history[0], late], [pick]), audit);
  assert.equal(calibrationAudit(rows.slice(1), [pick]).count, 0);
  assert.equal(calibrationAudit(rows, [{...pick, line: 11}]).count, 0);
  assert.equal(calibrationAudit(rows, [{...pick, result: 'void'}]).count, 0);
});

test('minutes, production and absence comparisons isolate one change on identical rows', () => {
  const row = sample(1);
  const [minutes, points, rebounds] = productionAudit([row, row]);
  assert.equal(minutes.count, 1);
  assert.equal(minutes.baseline, 5);
  assert.equal(minutes.minutesOnly, 0);
  assert.equal(points.minutesOnly, 0.5);
  assert.equal(points.rateOnly, 3);
  assert.equal(points.both, 6.75);
  assert.equal(rebounds.baseline, null);
  assert.equal(usageAudit([row])[0].neutral, 3);
  assert.equal(usageAudit([{...row, usageFactor: 1}])[0].count, 0);
});

test('coverage counts games and missing checkpoints separately and prioritizes forecasts', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE games(id,scheduled_at,home_team_id,away_team_id,sport,league,season,status);
    CREATE TABLE canonical_teams(id,name);
    CREATE TABLE player_predictions(game_id,generated_at,excluded_reason);
    CREATE TABLE market_lines(game_id,scope,captured_at,over_odds,under_odds,line);
    INSERT INTO canonical_teams VALUES (1,'Home'),(2,'Away');
    INSERT INTO games VALUES (1,'2026-12-11T12:00:00Z',1,2,'basketball','NBA','2026/27','final'),
      (2,'2026-12-10T12:00:00Z',1,2,'basketball','NBA','2026/27','final');
    INSERT INTO player_predictions VALUES(2,'2026-12-10T11:40:00Z',NULL);
    INSERT INTO market_lines VALUES (2,'player','2026-12-10T11:45:00Z',2,2,2.5),
      (2,'player','2026-12-10T11:45:00Z',2,2,3.5),(1,'player','2026-12-11T12:01:00Z',2,2,3.5);`);
  const result = coverageAudit(db, '2026/27');
  assert.equal(result.priced, 1);
  assert.equal(result.missingWindows, 7);
  assert.equal(result.missing[0].gameId, 2);
  assert.equal(result.missing.some(row => row.gameId === 2 && row.window === 't15'), false);
});

test('replay excludes post-tip predictions and future history and keeps model versions separate', async () => {
  const {Readable} = require('node:stream');
  const {replayAudit} = require('../server/audit-nba-replay');
  const valid = {sport: 'basketball', league: 'NBA', gameId: 'g', playerId: 'p', predictionId: 'id',
    season: '2026/27', modelName: 'rolling-form', modelVersion: '7', generatedAt: '2026-12-10T11:00:00Z',
    scheduledAt: '2026-12-10T12:00:00Z', cutoffAt: '2026-12-10T11:00:00Z', actualRecordedAt: '2026-12-10T16:00:00Z',
    forecast: {minutes: {estimate: 20}, production: {}}, actual: {minutes: 25},
    featureSnapshot: {recent: [1,2,3].map(i => ({gameId: String(i), minutes: 30, scheduledAt: '2026-12-01T12:00:00Z'}))}};
  const late = {...valid, playerId: 'late', generatedAt: valid.scheduledAt};
  const future = {...valid, playerId: 'future', featureSnapshot: {recent: valid.featureSnapshot.recent.map(line =>
    ({...line, scheduledAt: valid.scheduledAt}))}};
  const groups = await replayAudit(Readable.from([valid, future, late, {...valid, modelVersion: '3'}]
    .map(row => JSON.stringify(row) + '\n')));
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map(g => g.production[0].count), [1,1]);
});
