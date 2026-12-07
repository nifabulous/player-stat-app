'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  CAPTURE_WINDOWS,
  captureWindowForGame,
  dueCaptureWindows,
  normalizeCaptureWindow,
} = require('../server/market-capture');

test('normalizes supported Stake capture window names', () => {
  assert.equal(normalizeCaptureWindow('24h'), 't24');
  assert.equal(normalizeCaptureWindow('t-1'), 't1');
  assert.equal(normalizeCaptureWindow('t-15'), 't15');
  assert.equal(normalizeCaptureWindow('15m'), 't15');
  assert.equal(normalizeCaptureWindow('closing'), 'closing');
  assert.equal(normalizeCaptureWindow('auto'), 'auto');
  assert.throws(() => normalizeCaptureWindow('t2'), /capture window/);
});

test('classifies captures relative to tipoff without treating post-tip rows as pregame', () => {
  const scheduledAt = '2026-12-04T01:00:00.000Z';
  assert.equal(captureWindowForGame({scheduledAt, capturedAt: '2026-12-03T01:00:00.000Z'}), 't24');
  assert.equal(captureWindowForGame({scheduledAt, capturedAt: '2026-12-04T00:57:00.000Z'}), 'closing');
  assert.equal(captureWindowForGame({scheduledAt, capturedAt: '2026-12-04T00:45:00.000Z'}), 't15');
  assert.equal(captureWindowForGame({scheduledAt, capturedAt: '2026-12-04T01:01:00.000Z'}), null);
});

test('returns only windows due in a scheduler tick', () => {
  const scheduledAt = '2026-12-04T01:00:00.000Z';
  const due = dueCaptureWindows({scheduledAt, now: '2026-12-03T00:59:00.000Z', toleranceMinutes: 5});
  assert.deepEqual(due, ['t24']);
  assert.equal(CAPTURE_WINDOWS.t1.offsetMinutes, 60);
  assert.equal(CAPTURE_WINDOWS.t15.offsetMinutes, 15);
});
