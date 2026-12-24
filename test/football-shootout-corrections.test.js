'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {CORRECTIONS} = require('../scripts/repair-football-shootout-scores');

test('every shootout correction removes exactly one goal from one side of one Flashscore match', () => {
  assert.ok(CORRECTIONS.length > 0);
  const ids = new Set();
  for (const item of CORRECTIONS) {
    assert.equal(item.source, 'flashscore');
    assert.ok(!ids.has(item.sourceMatchId), `listed twice: ${item.sourceMatchId}`);
    ids.add(item.sourceMatchId);
    const removed = [item.from[0] - item.to[0], item.from[1] - item.to[1]].sort();
    assert.deepEqual(removed, [0, 1], `${item.date} ${item.home} v ${item.away}`);
    assert.ok(item.to.every(goals => Number.isInteger(goals) && goals >= 0));
  }
});
