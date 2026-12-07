'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeBasketballPosition,
  basketballStarterSlots,
  basketballPlayerMarker,
  basketballCourtLineup,
  basketballLineupInspector,
  basketballTeamDetailColumn,
} = require('../public/app/basketball-lineup');

test('normalizes exact and combined basketball positions without guessing generic roles', () => {
  assert.deepEqual(normalizeBasketballPosition('PG'), {code:'PG', label:'Point guard', generic:false});
  assert.deepEqual(normalizeBasketballPosition('SF/PF'), {code:'SF', label:'Small forward', generic:false});
  assert.deepEqual(normalizeBasketballPosition('C-F'), {code:'C', label:'Centre', generic:false});
  assert.deepEqual(normalizeBasketballPosition('G'), {code:'G', label:'Guard', generic:true});
  assert.deepEqual(normalizeBasketballPosition('F'), {code:'F', label:'Forward', generic:true});
  assert.deepEqual(normalizeBasketballPosition(null), {code:'UN', label:'Unassigned', generic:true});
});

test('assigns starters to tactical slots and flexes duplicate positions into adjacent roles', () => {
  const players = [
    {name:'Point', started:true, position:'PG'},
    {name:'Shooter', started:true, position:'SG'},
    {name:'Wing', started:true, position:'SF'},
    {name:'Centre', started:true, position:'C'},
    {name:'Second centre', started:true, position:'C'},
    {name:'DNP', started:true, position:'SG', played:false, availabilityStatus:'did-not-play'},
  ];
  const result = basketballStarterSlots(players);
  assert.deepEqual(Object.fromEntries(Object.entries(result.slots).map(([role, player]) => [role, player?.name || null])), {
    PG:'Point', SG:'Shooter', SF:'Wing', PF:'Second centre', C:'Centre',
  });
  assert.equal(result.slots.PF.name, 'Second centre');
  assert.deepEqual(result.unassigned, []);
});

test('uses generic and secondary positions when a starter needs a tactical slot', () => {
  const result = basketballStarterSlots([
    {name:'Guard one', started:true, position:'PG'},
    {name:'Guard two', started:true, position:'G'},
    {name:'Forward', started:true, position:'F-G'},
    {name:'Centre one', started:true, position:'C'},
    {name:'Centre two', started:true, position:'C'},
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(result.slots).map(([role, player]) => [role, player?.name || null])), {
    PG:'Guard one', SG:'Guard two', SF:'Forward', PF:'Centre two', C:'Centre one',
  });
  assert.equal(result.unassigned.length, 0);
  assert.equal(result.assignments.get('Centre two'), 'PF');
});

test('renders both teams on one accessible full court with all five role labels', () => {
  const html = basketballCourtLineup({
    game:{homeScore:101, awayScore:98},
    away:{team:{name:'Away'}, players:[
      {playerId:'a1', name:'Away PG', started:true, position:'PG', points:12, minutes:28, counts:{reb:3, ast:4, tpm:2}},
    ]},
    home:{team:{name:'Home'}, players:[]},
  }, null);
  for (const role of ['PG','SG','SF','PF','C']) assert.match(html, new RegExp(`>${role}<`));
  assert.match(html, /class="basketball-court/);
  assert.match(html, /class="basketball-court basketball-court--horizontal"/);
  assert.match(html, /data-layout="horizontal"/);
  assert.match(html, /data-blineup-player="a1"/);
  assert.match(html, /aria-controls="basketball-lineup-inspector"/);
  assert.match(html, /provider lineup incomplete/i);
});

test('keeps the full player name accessible while using a compact court label', () => {
  const html = basketballPlayerMarker({playerId:'w1', name:'Victor Wembanyama', started:true, position:'C'}, 'away', 'C', false);
  assert.match(html, /aria-label="Victor Wembanyama, Centre, away starter"/);
  assert.match(html, /V\. Wembanyama/);
});

test('renders a selected player inspector with box-score fields', () => {
  const html = basketballLineupInspector({
    home:{team:{name:'Home'}, players:[{playerId:'h1', name:'Home C', started:true, position:'C', minutes:31, points:20, counts:{reb:9, ast:2, tpm:1}}]},
    away:{team:{name:'Away'}, players:[]},
  }, 'h1');
  assert.match(html, /id="basketball-lineup-inspector"/);
  assert.match(html, /Home C/);
  assert.match(html, />REB</);
  assert.match(html, />3PM</);
});

test('inspector explains when a player is assigned to an adjacent tactical slot', () => {
  const html = basketballLineupInspector({
    home:{team:{name:'Home'}, players:[
      {playerId:'h1', name:'Starting Centre', started:true, position:'C'},
      {playerId:'h2', name:'Second Centre', started:true, position:'C'},
    ]},
    away:{team:{name:'Away'}, players:[]},
  }, 'h2');
  assert.match(html, /Centre, playing Power forward, Starter/);
});

test('fills a missing tactical slot with a duplicate position instead of unassigned', () => {
  const result = basketballStarterSlots([
    {playerId:'pg', name:'Point', started:true, position:'PG'},
    {playerId:'sg', name:'Shooter', started:true, position:'SG'},
    {playerId:'sf', name:'Wing', started:true, position:'SF'},
    {playerId:'c1', name:'Centre one', started:true, position:'C'},
    {playerId:'c2', name:'Centre two', started:true, position:'C'},
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(result.slots).map(([role, player]) => [role, player?.name || null])), {
    PG:'Point', SG:'Shooter', SF:'Wing', PF:'Centre two', C:'Centre one',
  });
  assert.deepEqual(result.unassigned, []);
  assert.equal(result.assignments.get('c2'), 'PF');
});

test('uses the open tactical slot for a starter with an unknown or repeated role', () => {
  const result = basketballStarterSlots([
    {playerId:'pg', name:'Point', started:true, position:'PG'},
    {playerId:'sg', name:'Shooter', started:true, position:'SG'},
    {playerId:'sf', name:'Wing', started:true, position:'SF'},
    {playerId:'c', name:'Centre', started:true, position:'C'},
    {playerId:'unknown', name:'Utility', started:true},
  ]);
  assert.equal(result.slots.PF.name, 'Utility');
  assert.deepEqual(result.unassigned, []);
  assert.equal(result.assignments.get('unknown'), 'PF');
});

test('renders away and home starter, bench, and unavailable columns', () => {
  const html = basketballTeamDetailColumn({team:{name:'Away'}, players:[
    {playerId:'a1', name:'Starter', started:true, played:true, position:'PG'},
    {playerId:'a2', name:'Bench', started:false, played:true, position:'SG'},
    {playerId:'a3', name:'Out', started:false, played:false, availabilityStatus:'did-not-play', position:'C'},
  ]}, 'away');
  assert.match(html, /Away/);
  assert.match(html, /Starters/);
  assert.match(html, /Bench/);
  assert.match(html, /Unavailable \/ DNP/);
  assert.match(html, /Starter/);
  assert.match(html, /Bench/);
  assert.match(html, /Out/);
});

test('links court markers to selectable roster rows and distinguishes tactical placement from roster role', () => {
  const html = basketballCourtLineup({
    game:{homeScore:101, awayScore:98, selectedProvider:'fixture-provider', updatedAt:'2026-11-27T08:00:00.000Z'},
    sourceUrls:['https://example.test/game'],
    sourceMeta:{provider:'fixture-provider', fetchedAt:'2026-11-27T08:05:00.000Z'},
    away:{team:{name:'Away'}, players:[
      {playerId:'a1', name:'Away Centre', started:true, position:'C'},
      {playerId:'a2', name:'Away Centre Two', started:true, position:'C'},
      {playerId:'a3', name:'Away Bench', started:false, position:'SG', played:true},
      {playerId:'a4', name:'Away Out', started:false, position:'PF', played:false, availabilityStatus:'did-not-play', notPlayedReason:'Injury'},
    ]},
    home:{team:{name:'Home'}, players:[]},
  }, 'a2');
  assert.match(html, /data-blineup-player="a2"[^>]*aria-describedby="lineup-row-a2"/);
  assert.match(html, /id="lineup-row-a2"[^>]*data-blineup-row-player="a2"/);
  assert.match(html, /lineup-roster-row/);
  assert.match(html, /data-lineup-status="starter"/);
  assert.match(html, /data-lineup-status="bench"/);
  assert.match(html, /data-lineup-status="unavailable"/);
  assert.match(html, /playing Power forward/);
  assert.match(html, /lineup-data-context/);
  assert.match(html, /fixture-provider/);
  assert.match(html, /data-lineup-layout-toggle/);
});

test('renders complete court geometry and portrait-first markers', () => {
  const html = basketballCourtLineup({
    game:{homeScore:101, awayScore:98},
    away:{team:{name:'Away'}, players:[{playerId:'a1', name:'Away C', started:true, position:'C'}]},
    home:{team:{name:'Home'}, players:[]},
  }, null);
  for (const hook of ['court-boundary','court-midline','court-center-circle','court-key','court-arc','court-three-point-line','court-corner-three','court-backboard','court-hoop']) assert.match(html, new RegExp(hook));
  assert.match(html, /class="court-lines" viewBox="0 0 94 50"/);
  for (const hook of ['court-svg-key','court-svg-free-throw-circle','court-svg-restricted','court-svg-three-point-arc','court-svg-lane-mark']) assert.match(html, new RegExp(hook));
  assert.match(html, /court-marker-portrait/);
  assert.match(html, /data-layout="horizontal"/);
  assert.match(html, /lineup-team-columns/);
});
