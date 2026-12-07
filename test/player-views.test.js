'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {pickHighlights, heatBands, ringDash, leaderOf, safeRate, safeDifference} = require('../public/player-views');

const squad = [
  {name: 'A', team: 'T1', pos: 'FW', val: {g: 13, a: 4, min: 1412, pc: 78.4}},
  {name: 'B', team: 'T2', pos: 'MF', val: {g: 5, a: 9, min: 1260, pc: 88.9}},
  {name: 'C', team: 'T3', pos: 'DF', val: {g: 1, a: 2, min: 400, pc: 95}},
  {name: 'D', team: 'T4', pos: 'GK', val: {g: null, a: null, min: 1620, pc: 61.5}},
];

test('football highlights pick the leader for each tile, in order', () => {
  const tiles = pickHighlights(squad, 'football');
  assert.deepEqual(tiles.map(t => t.key), ['goals', 'assists', 'minutes', 'pass']);
  assert.equal(tiles[0].player.name, 'A');
  assert.equal(tiles[1].player.name, 'B');
  assert.equal(tiles[2].player.name, 'D');
});

test('pass accuracy needs 900 minutes, so a short-minutes outlier is ignored', () => {
  const pass = pickHighlights(squad, 'football').find(t => t.key === 'pass');
  assert.equal(pass.player.name, 'B');
});

test('the pass floor drops for a partial season, so a short-minutes player can still lead', () => {
  const partial = [
    {name: 'X', team: 'T1', pos: 'MF', val: {g: 2, a: 1, min: 600, pc: 90}},
    {name: 'Y', team: 'T2', pos: 'FW', val: {g: 5, a: 0, min: 630, pc: 70}},
  ];
  const pass = pickHighlights(partial, 'football').find(t => t.key === 'pass');
  assert.equal(pass.player.name, 'X');
});

test('basketball shows no highlight row yet', () => {
  assert.deepEqual(pickHighlights(squad, 'basketball'), []);
});

test('leaderOf skips missing values and applies the minutes floor only when asked', () => {
  assert.equal(leaderOf(squad, 'g').value, 13);
  assert.equal(leaderOf([{val: {}}], 'g'), null);
  assert.equal(leaderOf(squad, 'pc', 900).player.name, 'B');
});

test('heat bands rank values in a column: top third high, middle third mid, bottom third low', () => {
  assert.deepEqual(heatBands([10, 20, 30]), ['low', 'mid', 'high']);
  assert.deepEqual(heatBands([1, 2, 3, 4]), ['low', 'mid', 'high', 'high']);
  assert.deepEqual(heatBands([null, 5, 5, 9]), [null, 'low', 'low', 'high']);
  assert.deepEqual(heatBands([7]), [null]);
  assert.deepEqual(heatBands([]), []);
});

test('ring dash fills to the percentage and clamps out-of-range values', () => {
  assert.equal(ringDash(50), '125.7 251.3');
  assert.equal(ringDash(0), '0.0 251.3');
  assert.equal(ringDash(150), '251.3 251.3');
  assert.equal(ringDash(undefined), '0.0 251.3');
});

test('safe derived metrics preserve missing values and reject zero denominators', () => {
  assert.equal(safeRate(null, 90, 90), null);
  assert.equal(safeRate(12, 0, 90), null);
  assert.equal(safeRate(12, 90, 90), 12);
  assert.equal(safeDifference(10, null), null);
  assert.equal(safeDifference(10, 2), 8);
});

test('percentages with zero attempts are missing, not 0%', () => {
  const {percentOf} = require('../public/player-views');
  assert.equal(percentOf(0, 0), null, 'no passes attempted means no pass completion rate');
  assert.equal(percentOf(null, 10), null);
  assert.equal(percentOf(3, null), null);
  assert.equal(percentOf(0, 4), 0, 'a measured zero stays zero');
  assert.equal(percentOf(2, 3), 66.7);
});

test('football pass, aerial and save rates use the zero-safe percentage', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'app', 'core.js'), 'utf8');
  const finish = source.match(/function finishFB\(v\)\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(finish, /v\.pc = percentOf\(v\.pcomp, v\.pa\)/);
  assert.match(finish, /v\.aw = percentOf\(v\.awon, v\.awatt\)/);
  assert.match(finish, /v\.svp = percentOf\(v\.sv, v\.sotf\)/);
});
