'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A deferred BEGIN takes a read lock first and upgrades to a write lock later. Two importers
// doing that at once fail with SQLITE_BUSY without the busy_timeout retry. BEGIN IMMEDIATE
// takes the write lock up front, so the second writer waits instead.
test('write transactions take the write lock up front', () => {
  const dir = path.join(__dirname, '..', 'server');
  const offenders = [];
  for (const name of fs.readdirSync(dir).filter(file => file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    source.split('\n').forEach((line, index) => {
      if (/exec\(['"`]BEGIN['"`]\)/.test(line)) offenders.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});
