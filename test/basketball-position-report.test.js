'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {buildReport} = require('../scripts/export-basketball-positions');

test('position report keeps player identity, both position views, and a review column', () => {
  const report = buildReport({
    meta:{season:'2026/27', source:'canonical', syncedAt:'2026-11-26T00:00:00.000Z'},
    teams:[{id:'t1', name:'Example Team'}],
    players:[{id:'p1', name:'Example Player', teamId:'t1', pos:'PG'}],
  }, [{player_id:'p1', primary_position:'PG', secondary_position:'SG', source:'official', confidence:1}], {generatedAt:'2026-11-26T00:00:00.000Z'});
  assert.match(report, /# Basketball player positions — 2026\/27/);
  assert.match(report, /Example Team/);
  assert.match(report, /Example Player/);
  assert.match(report, /\| PG \| PG \/ SG \| official \| 100% \| \|/);
  assert.match(report, /Your verified position/);
});
