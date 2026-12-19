'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('competition manager exposes global sport and readiness controls', () => {
  const source = fs.readFileSync('public/app/competition-manager.js', 'utf8');
  assert.match(source, /\/api\/competitions\?sport=/);
  assert.match(source, /competitionPicker/);
  assert.match(source, /seasonPicker/);
  assert.match(source, /psl:scopechange/);
});
