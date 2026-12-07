'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {openDb} = require('../server/db');
const {runLearningCycle} = require('../server/prediction-learning');

function jsonOutput(value) {
  return `${JSON.stringify(value)}\n`;
}

test('exports and validates settled data but does not train before the readiness gate', () => {
  const db = openDb(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-learning-'));
  const calls = [];
  const result = runLearningCycle(db, {
    sport: 'basketball', season: '2026/27', outputDir: dir, modelsDir: dir,
    execFileSync: (file, args) => {
      calls.push({file, args});
      return jsonOutput({ready_for_training: false, rows: 12, missing_rows: 38, quality: {duplicate_prediction_ids: 0, cutoff_violations: 0}});
    },
  });
  assert.equal(result.status, 'waiting');
  assert.equal(result.validation.ready_for_training, false);
  assert.equal(result.challenger, null);
  assert.equal(calls.length, 1);
  assert.match(calls[0].file, /python/);
  assert.equal(fs.existsSync(result.exportPath), true);
  db.close();
});

test('trains and persists a challenger report only after validation passes', () => {
  const db = openDb(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-learning-ready-'));
  const calls = [];
  const report = {schema_version: 1, model: {name: 'ridge-challenger', version: '0.1'}, rows: 176, promotion: {eligible: false, reasons: ['holdout is too small']}};
  const result = runLearningCycle(db, {
    sport: 'basketball', season: '2026/27', outputDir: dir, modelsDir: dir,
    execFileSync: (file, args) => {
      calls.push({file, args});
      if (args[0].endsWith('validate_training_data.py')) return jsonOutput({ready_for_training: true, rows: 176, missing_rows: 0, quality: {duplicate_prediction_ids: 0, cutoff_violations: 0}});
      fs.writeFileSync(args[args.indexOf('--output') + 1], `${JSON.stringify(report)}\n`);
      return jsonOutput(report);
    },
  });
  assert.equal(result.status, 'retained');
  assert.equal(result.challenger.report.promotion.eligible, false);
  assert.equal(calls.length, 2);
  assert.match(calls[1].file, /python/);
  assert.equal(fs.existsSync(result.reportPath), true);
  db.close();
});

test('learning failures are returned as a non-blocking result', () => {
  const db = openDb(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-learning-failure-'));
  const result = runLearningCycle(db, {
    sport: 'basketball', season: '2026/27',
    outputDir: dir,
    modelsDir: dir,
    execFileSync: () => { throw new Error('python unavailable'); },
  });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /python unavailable/);
  db.close();
});

test('a hung Python process cannot stall the daily import', () => {
  const db = openDb(':memory:');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-stat-learning-'));
  const options = [];
  runLearningCycle(db, {
    sport: 'basketball', season: '2026/27', outputDir: dir, modelsDir: dir, pythonTimeoutMs: 1234,
    execFileSync: (file, args, opts) => {
      options.push(opts);
      return jsonOutput({ready_for_training: false, rows: 0, missing_rows: 50, quality: {}});
    },
  });
  assert.equal(options[0].timeout, 1234);
  assert.equal(options[0].killSignal, 'SIGKILL');
  db.close();
});

test('the Python timeout defaults to ten minutes and reads PSL_PYTHON_TIMEOUT_MS', () => {
  const {pythonTimeoutMs} = require('../server/prediction-learning');
  assert.equal(pythonTimeoutMs({}), 600000);
  assert.equal(pythonTimeoutMs({PSL_PYTHON_TIMEOUT_MS: '90000'}), 90000);
  assert.equal(pythonTimeoutMs({PSL_PYTHON_TIMEOUT_MS: 'nonsense'}), 600000);
});
