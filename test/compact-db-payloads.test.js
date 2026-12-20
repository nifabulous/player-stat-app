'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {compactPayloadObject, compactTablePayloads} = require('../server/compact-db-payloads');

test('compactPayloadObject strips redundant links/logos/headshot while preserving injury fields', () => {
  const input = {
    id: '540374',
    status: 'Out',
    shortComment: 'Hip injury',
    longComment: 'Will miss Sunday.',
    date: '2026-11-21T22:12Z',
    links: [{href: 'https://example.com/1'}, {href: 'https://example.com/2'}],
    logos: [{href: 'https://example.com/logo.png'}],
    headshot: {href: 'https://example.com/head.png'},
    athlete: {
      id: '3146557',
      displayName: 'Jock Landale',
      shortName: 'J. Landale',
      position: {abbreviation: 'C', displayName: 'Center'},
      links: Array.from({length: 12}, (_, i) => ({href: `https://example.com/p/${i}`})),
      headshot: {href: 'https://example.com/p.png'},
      team: {
        id: '1',
        abbreviation: 'ATL',
        displayName: 'Atlanta Hawks',
        logos: Array.from({length: 10}, (_, i) => ({href: `https://example.com/at/${i}`})),
        links: Array.from({length: 8}, (_, i) => ({href: `https://example.com/atl/${i}`})),
      },
    },
    team: {
      id: '1',
      abbreviation: 'ATL',
      displayName: 'Atlanta Hawks',
      name: 'Hawks',
      logos: Array.from({length: 10}, (_, i) => ({href: `https://example.com/t/${i}`})),
      links: Array.from({length: 8}, (_, i) => ({href: `https://example.com/tl/${i}`})),
    },
  };
  const out = compactPayloadObject(input);
  assert.equal(out.status, 'Out');
  assert.equal(out.shortComment, 'Hip injury');
  assert.equal(out.longComment, 'Will miss Sunday.');
  assert.equal(out.date, '2026-11-21T22:12Z');
  assert.equal(out.athlete.displayName, 'Jock Landale');
  assert.equal(out.athlete.position.displayName, 'Center');
  assert.equal(out.team.abbreviation, 'ATL');
  assert.equal(out.links, undefined);
  assert.equal(out.logos, undefined);
  assert.equal(out.headshot, undefined);
  assert.equal(out.athlete.links, undefined);
  assert.equal(out.athlete.team.logos, undefined);
  assert.equal(out.athlete.team.links, undefined);
  assert.equal(out.athlete.team.abbreviation, 'ATL');
  assert.equal(out.team.logos, undefined);
  assert.ok(JSON.stringify(out).length < JSON.stringify(input).length);
});

test('compactPayloadObject preserves __proto__ as an own property', () => {
  const input = JSON.parse('{"__proto__":{"polluted":true},"status":"Out","links":["drop"]}');
  const out = compactPayloadObject(input);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(out, '__proto__'), true);
  assert.equal(out.polluted, undefined);
  assert.equal(out.links, undefined);
});

test('compactTablePayloads supports dry-run and apply cleanly', () => {
  const db = openDb(':memory:');
  try {
    const bigPayload = JSON.stringify({
      id: '1',
      status: 'Out',
      shortComment: 'Ankle sprain',
      athlete: {id: '10', displayName: 'Test Player', links: Array.from({length: 15}, (_, i) => ({href: `https://example.com/${i}`}))},
      team: {id: '1', abbreviation: 'TST', logos: Array.from({length: 15}, (_, i) => ({href: `https://example.com/l/${i}`}))},
    });
    db.prepare(`INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, player_name, reported_status, availability_status, observed_at, payload_json)
      VALUES ('basketball', 'NBA', '2026/27', 'espn', 'e1', 'p1', 'Test Player', 'out', 'out', '2026-12-19T22:00:00.000Z', ?)`).run(bigPayload);

    const dry = compactTablePayloads(db, 'player_injury_reports', {dryRun: true});
    assert.equal(dry.changed, 1);
    assert.ok(dry.bytesAfter < dry.bytesBefore);
    assert.equal(db.prepare('SELECT payload_json FROM player_injury_reports').get().payload_json.length, bigPayload.length);

    const applied = compactTablePayloads(db, 'player_injury_reports', {dryRun: false});
    assert.equal(applied.changed, 1);
    const updated = db.prepare('SELECT payload_json FROM player_injury_reports').get().payload_json;
    assert.ok(updated.length < bigPayload.length);
    assert.equal(JSON.parse(updated).shortComment, 'Ankle sprain');
  } finally {
    db.close();
  }
});
