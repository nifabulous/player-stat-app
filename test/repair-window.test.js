'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {assertOutsideImportWindow} = require('../scripts/repair-football-integrity');

// Lagos is UTC+1 all year.
test('the repair refuses 07:30 to 08:29 WAT and allows the minutes either side', () => {
  assert.throws(() => assertOutsideImportWindow(new Date('2026-12-18T06:30:00Z')), /import window/);
  assert.throws(() => assertOutsideImportWindow(new Date('2026-12-18T07:29:00Z')), /import window/);
  assert.doesNotThrow(() => assertOutsideImportWindow(new Date('2026-12-18T06:29:00Z')));
  assert.doesNotThrow(() => assertOutsideImportWindow(new Date('2026-12-18T07:30:00Z')));
  assert.doesNotThrow(() => assertOutsideImportWindow(new Date('2026-12-18T12:00:00Z')));
});
