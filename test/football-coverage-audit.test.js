'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {P1_FOOTBALL_TARGETS} = require('../server/football/competition-targets');
const {auditFootballCoverage} = require('../server/football/coverage-audit');
const {normalizeText} = require('../server/football-normalize');

test('P1 football targets are 30 leagues, 13 continental or international competitions and 6 cups', () => {
  const groups = Object.groupBy(P1_FOOTBALL_TARGETS, t => t.group);
  assert.equal(P1_FOOTBALL_TARGETS.length, 49);
  assert.equal(groups['domestic-league'].length, 30);
  assert.equal(groups.continental.length + groups.international.length, 13);
  assert.equal(groups['domestic-cup'].length, 6);
});

test('target keys and every name or alias are unique', () => {
  const keys = P1_FOOTBALL_TARGETS.map(t => t.key);
  assert.equal(new Set(keys).size, keys.length);
  const names = P1_FOOTBALL_TARGETS.flatMap(t => [t.name, ...t.aliases]).map(normalizeText);
  assert.equal(new Set(names).size, names.length);
});

test('every target declares a valid kind and season format', () => {
  for (const target of P1_FOOTBALL_TARGETS) {
    assert.ok(['league', 'cup', 'international'].includes(target.kind), target.key);
    assert.ok(['split', 'calendar'].includes(target.format), target.key);
  }
});

test('audit never reports a provider as wired unless that provider config names the competition', () => {
  const audit = auditFootballCoverage();
  assert.equal(audit.total, 49);
  for (const row of audit.rows) {
    if (row.status === 'wired-unverified') assert.ok(row.wiredSources.length > 0, row.key);
    if (row.wiredSources.length === 0) assert.notEqual(row.status, 'wired-unverified', row.key);
    if (!row.registered) assert.equal(row.status, 'unregistered', row.key);
  }
  const copa = audit.rows.find(r => r.key === 'copa-del-rey');
  assert.equal(copa.status, 'unregistered');
  assert.deepEqual(copa.wiredSources, []);
});

test('audit resolves renamed competitions through aliases', () => {
  const rows = new Map(auditFootballCoverage().rows.map(r => [r.key, r]));
  assert.equal(rows.get('argentine-primera-division').flashscoreKey, 'argentina-liga-profesional');
  assert.equal(rows.get('mls').flashscoreKey, 'mls');
  assert.equal(rows.get('brazilian-serie-a').flashscoreKey, 'brasileirao');
});
