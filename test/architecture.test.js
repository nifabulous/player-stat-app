'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');

test('architecture budgets keep new source files from becoming god files', () => {
  const result = spawnSync(process.execPath, ['scripts/check-architecture.js'], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /ARCHITECTURE CHECK: PASS/);
});
