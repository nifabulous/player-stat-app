'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const files = [
  ...fs.readdirSync(PUBLIC).filter(name => /\.(js|html)$/.test(name)).map(name => path.join(PUBLIC, name)),
  ...fs.readdirSync(path.join(PUBLIC, 'app')).filter(name => name.endsWith('.js')).map(name => path.join(PUBLIC, 'app', name)),
];

// Comment lines may describe glyphs; only code and markup reach the screen.
function codeLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n')
    .map((line, index) => ({line, number: index + 1}))
    .filter(({line}) => !/^\s*(\/\/|\/\*|\*)/.test(line));
}

test('user-facing copy has no middle dots, en or em dashes, or pipe separators', () => {
  const offenders = [];
  for (const file of files) {
    for (const {line, number} of codeLines(file)) {
      if (/[·–—]/.test(line) || /\S \| \S/.test(line.replace(/\|\|/g, ''))) offenders.push(`${path.relative(PUBLIC, file)}:${number}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('calendar dates use the same day month year format as the rest of the app', () => {
  const {formatCalendarDate} = require('../public/player-views');
  assert.equal(formatCalendarDate('2026-11-27'), '27 Nov 2026');
  assert.equal(formatCalendarDate(null), 'n/a');
  assert.equal(formatCalendarDate('not a date'), 'n/a');
});

test('notes describe missing values the way the tables print them (n/a, not a dash)', () => {
  const offenders = [];
  for (const file of files) {
    for (const {line, number} of codeLines(file)) if (/A dash means/.test(line)) offenders.push(`${path.relative(PUBLIC, file)}:${number}`);
  }
  assert.deepEqual(offenders, []);
});

test('the lineup freshness line shows a readable time, not a raw ISO timestamp', () => {
  const source = fs.readFileSync(path.join(PUBLIC, 'app', 'basketball-lineup.js'), 'utf8');
  assert.doesNotMatch(source, /`Updated \$\{escLabel\(fetchedAt\)\}`/);
  assert.match(source, /Updated \$\{escLabel\(readableTime\(fetchedAt\)\)\}/);
});
