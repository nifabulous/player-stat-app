'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {localDateKey, nextLocalCalendarDate, utcBoundsForLocalDate} = require('../server/prediction-schedule');

test('derives local calendar dates without relying on the host timezone', () => {
  assert.equal(localDateKey('2026-11-27T20:00:00.000Z', 'Africa/Lagos'), '2026-11-27');
  assert.equal(nextLocalCalendarDate('2026-11-27T20:00:00.000Z', 'Africa/Lagos'), '2026-11-28');
  assert.equal(localDateKey('2026-11-28T23:30:00.000Z', 'Africa/Lagos'), '2026-11-29');
  assert.equal(nextLocalCalendarDate('2026-11-28T23:30:00.000Z', 'Africa/Lagos'), '2026-11-30');
});

test('rejects invalid timezone/date input instead of silently shifting the slate', () => {
  assert.throws(() => localDateKey('not-a-date', 'Africa/Lagos'), /invalid date/i);
  assert.throws(() => localDateKey('2026-11-27T20:00:00.000Z', 'Not/AZone'), /time zone/i);
});

test('converts a local calendar day into half-open UTC bounds', () => {
  assert.deepEqual(utcBoundsForLocalDate('2026-11-29', 'Africa/Lagos'), {
    start: '2026-11-28T23:00:00.000Z',
    end: '2026-11-29T23:00:00.000Z',
  });
});
