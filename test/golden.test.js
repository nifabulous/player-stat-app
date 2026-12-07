'use strict';
// The sample league must come out of the server exactly as it did in the page before the backend existed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {openDb, readSport} = require('../server/db');
const {seedSample} = require('../server/seed');
const {toDataset} = require('../server/dataset');
const {keysFor} = require('../server/keys');

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'golden.json'), 'utf8'));

function sampleDatasets() {
  const db = openDb(':memory:');
  seedSample(db, 'football');
  seedSample(db, 'basketball');
  const out = {
    football: toDataset(readSport(db, 'football')),
    basketball: toDataset(readSport(db, 'basketball')),
  };
  db.close();
  return out;
}

const DS = sampleDatasets();
const byId = id => [...DS.football.players, ...DS.basketball.players].find(p => p.id === id);

test('golden: team names and order match', () => {
  assert.deepEqual(DS.football.teams.map(t => t.name), golden.teams.football);
  assert.deepEqual(DS.basketball.teams.map(t => t.name), golden.teams.basketball);
});

test('golden: sample teams play 34 football and 72 basketball games', () => {
  assert.ok(DS.football.teams.every(t => t.games === 34));
  assert.ok(DS.basketball.teams.every(t => t.games === 72));
});

test('golden: every player matches on identity, season counts, form and trend', () => {
  assert.equal(golden.players.length, DS.football.players.length + DS.basketball.players.length);
  for (const g of golden.players) {
    const p = byId(g.id);
    assert.ok(p, `missing player ${g.id}`);
    assert.equal(p.name, g.name, g.id);
    assert.equal(p.team, g.team, g.id);
    assert.equal(p.pos, g.pos, g.id);
    assert.equal(p.age, g.age, g.id);
    assert.deepEqual(p.form, g.form, `${g.id} form`);
    assert.deepEqual(p.trend, g.trend, `${g.id} trend`);
    assert.equal(p.trendName, g.trendName, `${g.id} trendName`);
    assert.deepEqual(p.counts, g.counts, `${g.id} counts`);
  }
});

test('golden: every opponent split matches', () => {
  for (const g of golden.players) {
    const p = byId(g.id);
    assert.deepEqual(Object.keys(p.vs).sort(), Object.keys(g.vs).sort(), `${g.id} opponents`);
    for (const opp of Object.keys(g.vs)) {
      assert.deepEqual(p.vs[opp], g.vs[opp], `${g.id} vs ${opp}`);
    }
  }
});

test('invariant: season counts equal the sum of the opponent splits', () => {
  for (const sport of ['football', 'basketball']) {
    const keys = keysFor(sport);
    for (const p of DS[sport].players) {
      const splits = Object.values(p.vs);
      for (const k of keys) {
        const sum = splits.reduce((s, v) => s + v[k], 0);
        assert.equal(p.counts[k], sum, `${p.id} ${k}`);
      }
    }
  }
});

test('invariant: no player has a split against their own team', () => {
  for (const sport of ['football', 'basketball']) {
    for (const p of DS[sport].players) {
      assert.ok(!(p.teamId in p.vs), `${p.id} has a split against ${p.teamId}`);
    }
  }
});

test('invariant: every split has the full set of count keys', () => {
  for (const sport of ['football', 'basketball']) {
    const keys = keysFor(sport).slice().sort();
    for (const p of DS[sport].players) {
      for (const v of Object.values(p.vs)) assert.deepEqual(Object.keys(v).sort(), keys, p.id);
    }
  }
});
