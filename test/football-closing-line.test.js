'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

// The closing-line analysis is Python; run its tests when Python with numpy is available, as CI may not have it.
test('the closing-line Python tests pass', t => {
  if (spawnSync('python3', ['-c', 'import numpy'], {encoding: 'utf8'}).status !== 0) { t.skip('python3 with numpy is not available'); return; }
  const run = spawnSync('python3', ['-m', 'unittest', 'ml.test_football_closing_line'], {cwd: path.join(__dirname, '..'), encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
});
