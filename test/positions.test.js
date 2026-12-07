'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {mapBasketballPosition, resolvePosition, POSITION_CONFIDENCE} = require('../server/positions');

test('maps combined basketball labels deterministically', () => {
  assert.deepEqual(mapBasketballPosition('PG'), {primaryPosition: 'PG', secondaryPosition: null});
  assert.deepEqual(mapBasketballPosition('G'), {primaryPosition: 'PG', secondaryPosition: 'SG'});
  assert.deepEqual(mapBasketballPosition('G-F'), {primaryPosition: 'SG', secondaryPosition: 'SF'});
  assert.deepEqual(mapBasketballPosition('F-G'), {primaryPosition: 'SF', secondaryPosition: 'SG'});
  assert.deepEqual(mapBasketballPosition('F'), {primaryPosition: 'SF', secondaryPosition: 'PF'});
  assert.deepEqual(mapBasketballPosition('F-C'), {primaryPosition: 'PF', secondaryPosition: 'C'});
  assert.deepEqual(mapBasketballPosition('C-F'), {primaryPosition: 'C', secondaryPosition: 'PF'});
  assert.deepEqual(mapBasketballPosition('unknown'), {primaryPosition: null, secondaryPosition: null});
});

test('uses official, reviewed, Flashscore, then unknown evidence', () => {
  assert.equal(POSITION_CONFIDENCE.official, 1);
  assert.equal(resolvePosition({official: {rawPosition: 'PG'}}).confidence, 1);
  assert.equal(resolvePosition({reviewed: {rawPosition: 'C'}}).confidence, .95);
  assert.equal(resolvePosition({flashscore: {rawPosition: 'PF'}}).confidence, .9);
  assert.equal(resolvePosition({}).primaryPosition, null);
  assert.equal(resolvePosition({}).confidence, 0);
});
