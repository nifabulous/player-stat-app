'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-import');
const {normalizeStakeFootballMatches} = require('../server/providers/stake-football');
// Stake's real Serie A response for Lecce v Inter (18 Dec 2026), trimmed to the offers that matter. The old mapping
// stored home 18.0 (from "Lecce & No"), draw 5.8 (from "1x2 (2up)") and over/under 4.1 / 1.21 (the 4.75 Asian
// total) for this match.
const EVENT = require('./fixtures/stake-football-lecce-inter.json');

function serieA() {
  const db = openDb(':memory:');
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Serie A', seasonLabel: '2026/27', matches: [{
      sourceMatchId: 'lecce-inter', date: '2026-12-18', kickoffTime: '2026-12-18T19:45:00.000Z', status: 'scheduled',
      home: {sourceTeamId: 'lecce', name: 'Lecce'}, away: {sourceTeamId: 'inter', name: 'Inter'}, lines: [],
    }],
  }, {now: '2026-12-18T12:00:00.000Z'});
  return db;
}

function normalize(db, events) {
  return normalizeStakeFootballMatches(events, {db, competition: 'Serie A', season: '2026/27', capturedAt: '2026-12-18T18:36:45.000Z'});
}

test('only the plain full-time markets are read from a real Stake event', () => {
  const db = serieA();
  const result = normalize(db, [EVENT]);
  assert.equal(result.matched, 1);
  const byMarket = Object.fromEntries(result.odds.map(row => [row.market, row]));
  assert.deepEqual([byMarket['1x2'].priceHome, byMarket['1x2'].priceDraw, byMarket['1x2'].priceAway], [9.6, 6.2, 1.24]);
  // The 2.5 line from the Asian total, where Stake puts the line on each selection.
  assert.deepEqual({line: byMarket.ou25.line, over: byMarket.ou25.priceOver, under: byMarket.ou25.priceUnder},
    {line: 2.5, over: 1.44, under: 2.65});
  // The Asian handicap pair nearest even prices, stored with the home line.
  assert.deepEqual({line: byMarket.ah.line, home: byMarket.ah.priceHome, away: byMarket.ah.priceAway},
    {line: 1.75, home: 1.84, away: 1.9});
  db.close();
});

test('a live, finished or already started event is not stored as a pregame price', () => {
  const db = serieA();
  for (const status of ['live', 'ended', 'suspended']) {
    const result = normalize(db, [{...EVENT, status}]);
    assert.deepEqual({matched: result.matched, rows: result.odds.length}, {matched: 0, rows: 0}, status);
  }
  // A stale "upcoming" status after kickoff is not trusted either.
  const late = normalizeStakeFootballMatches([EVENT], {db, competition: 'Serie A', season: '2026/27', capturedAt: '2026-12-18T19:46:00.000Z'});
  assert.deepEqual({matched: late.matched, rows: late.odds.length}, {matched: 0, rows: 0});
  // Without a readable kickoff the capture cannot be shown to be pregame.
  const unknown = normalize(db, [{...EVENT, startsAt: 'not a time'}]);
  assert.deepEqual({matched: unknown.matched, rows: unknown.odds.length}, {matched: 0, rows: 0});
  // Nor can it without a readable capture time: the whole import is refused.
  for (const capturedAt of [undefined, '', 'yesterday']) {
    assert.throws(() => normalizeStakeFootballMatches([EVENT], {db, competition: 'Serie A', season: '2026/27', capturedAt}), /capturedAt/);
  }
  db.close();
});

test('variant 1x2 offers never stand in for the real one, and an incomplete 1x2 is dropped', () => {
  const db = serieA();
  const variantsOnly = {...EVENT, offers: EVENT.offers.filter(offer => offer.name !== '1x2')};
  const markets = normalize(db, [variantsOnly]).odds.map(row => row.market).sort();
  assert.deepEqual(markets, ['ah', 'ou25']);
  const noDraw = {...EVENT, offers: EVENT.offers.map(offer => (offer.name === '1x2'
    ? {...offer, selections: offer.selections.filter(selection => selection.name !== 'Draw')} : offer))};
  assert.equal(normalize(db, [noDraw]).odds.some(row => row.market === '1x2'), false);
  db.close();
});

test('a 1x2 whose implied probabilities sum below one is not a single market and is dropped', () => {
  const db = serieA();
  const mixed = {...EVENT, offers: EVENT.offers.map(offer => (offer.name === '1x2'
    ? {...offer, selections: offer.selections.map(selection => ({...selection, decimalOdds: 9}))} : offer))};
  assert.equal(normalize(db, [mixed]).odds.some(row => row.market === '1x2'), false);
  db.close();
});
