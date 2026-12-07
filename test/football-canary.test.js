'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {buildFootballCanaryReport} = require('../server/football-canary');

test('canary report is honest when no capture or calibration evidence exists', () => {
  const db = openDb(':memory:');
  const report = buildFootballCanaryReport(db, {competition: 'Premier League', season: '2026/27', now: '2026-12-06T00:00:00.000Z'});
  assert.equal(report.status, 'waiting');
  assert.equal(report.gates.marketEvidence, false);
  assert.equal(report.gates.calibrationReady, false);
  assert.equal(report.gates.readyForRecommendations, false);
  assert.deepEqual(report.captureWindows, []);
  db.close();
});
