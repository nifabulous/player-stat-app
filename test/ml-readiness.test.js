'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {TRAINING_SCHEMA_VERSION} = require('../server/prediction-training');

const SCRIPT = path.join(__dirname, '..', 'ml', 'validate_training_data.py');

function runValidator(rows, extraArgs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-ml-'));
  const input = path.join(dir, 'training.jsonl');
  fs.writeFileSync(input, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const result = spawnSync('python3', [SCRIPT, '--input', input, ...extraArgs], {encoding: 'utf8'});
  return {result, report: JSON.parse(result.stdout)};
}

function row(index) {
  return {
    schemaVersion: TRAINING_SCHEMA_VERSION,
    predictionId: `ml-${index}`,
    runId: 'run-1',
    gameId: `game-${index}`,
    playerId: `player-${index}`,
    playerName: `Player ${index}`,
    sport: 'basketball',
    league: 'NBA',
    season: '2026/27',
    scheduledAt: `2026-11-${String((index % 20) + 1).padStart(2, '0')}T10:00:00.000Z`,
    generatedAt: '2026-11-20T09:00:00.000Z',
    cutoffAt: '2026-11-01T09:00:00.000Z',
    modelName: 'rolling-form',
    modelVersion: '2',
    featureSnapshot: {recentGames: 10},
    forecast: {},
    actual: {minutes: 30, points: 20, rebounds: 6, assists: 5, threes: 2, pra: 31},
    actualRecordedAt: '2026-11-21T09:00:00.000Z',
  };
}

test('Python validator reports an honest not-ready training gate', () => {
  const {result, report} = runValidator([row(1)]);
  assert.equal(result.status, 0);
  assert.equal(report.ready_for_training, false);
  assert.equal(report.rows, 1);
  assert.equal(report.missing_rows, 49);
  assert.equal(report.quality.cutoff_violations, 0);
});

test('Python validator passes the gate only when every common stat meets the minimum', () => {
  const rows = Array.from({length: 50}, (_, index) => row(index + 1));
  const {result, report} = runValidator(rows, ['--minimum-rows', '50']);
  assert.equal(result.status, 0);
  assert.equal(report.ready_for_training, true);
  assert.equal(report.missing_rows, 0);
  assert.equal(report.stats.points, 50);
});

test('Python validator strict mode exits non-zero when training is blocked', () => {
  const {result, report} = runValidator([row(1)], ['--strict']);
  assert.equal(result.status, 2);
  assert.equal(report.ready_for_training, false);
});

test('Python validator blocks the same player-game exported twice under different model versions', () => {
  const rows = Array.from({length: 50}, (_, index) => row(index + 1));
  rows.push({...row(1), predictionId: 'ml-1-v1', modelVersion: '1'});
  const {report} = runValidator(rows, ['--minimum-rows', '50']);
  assert.equal(report.quality.duplicate_player_games, 1);
  assert.equal(report.ready_for_training, false);
});

test('Python validator says why it is blocked when the sample is large enough but quality fails', () => {
  const rows = Array.from({length: 50}, (_, index) => ({...row(index + 1), schemaVersion: TRAINING_SCHEMA_VERSION - 1}));
  const {report} = runValidator(rows, ['--minimum-rows', '50']);
  assert.equal(report.ready_for_training, false);
  assert.equal(report.quality.schema_mismatches, 50);
  assert.doesNotMatch(report.next_step, /Collect 0 more/);
  assert.match(report.next_step, /schema_mismatches/);
});

test('Python validator expects the schema version the Node exporter writes', () => {
  const {report} = runValidator([row(1)]);
  assert.equal(report.schema_version, TRAINING_SCHEMA_VERSION);
  assert.equal(report.quality.schema_mismatches, 0);
});
