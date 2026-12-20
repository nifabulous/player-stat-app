'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../public/app/specialist-model');

const threePmResult = () => ({
  overCandidates: [{gameId: 'g1', playerId: 'p1'}],
  avoidHotStreaks: [{gameId: 'g1', playerId: 'p2'}],
  injuryExcluded: [{gameId: 'g1', playerId: 'p4'}],
  projections: [
    {gameId: 'g1', playerId: 'p1', playerName: 'Stephen Curry', position: 'PG', teamName: 'Golden State Warriors', opponentName: 'Milwaukee Bucks', matchup: 'Golden State Warriors @ Milwaukee Bucks', scheduledAt: '2026-12-21T01:00:00.000Z', expectedMinutes: 27.88, expectedTpa: 10.2, expectedTpp: 0.4015, expectedTpm: 4.097, p1Plus: 0.964, p2Plus: 0.866, p3Plus: 0.715, p4Plus: 0.544, l5TpmGames: [9, 6, 3, 8, 2], l5Tpa: 54, l5Tpm: 28, l5Tpp: 0.5185, injuryStatus: 'questionable', injuryReport: {reportedStatus: 'day-to-day', shortComment: 'Curry (elbow) is questionable', source: 'espn-injuries', observedAt: '2026-12-20T09:14:11.000Z'}, reasonCodes: ['OPPONENT_3PA_ALLOWANCE', 'INJURY_QUESTIONABLE'], beneficiaryOf: [], conditionalMinutes: 31.1, participationProb: 0.9, rotationRole: 'starter'},
    {gameId: 'g1', playerId: 'p2', playerName: 'Hot Hand', teamName: 'Boston Celtics', opponentName: 'Miami Heat', matchup: 'Boston Celtics @ Miami Heat', scheduledAt: '2026-12-21T01:00:00.000Z', expectedMinutes: 30, expectedTpa: 7, expectedTpp: 0.38, expectedTpm: 2.4, p1Plus: 0.9, p2Plus: 0.6, p3Plus: 0.3, p4Plus: 0.1, injuryStatus: 'available', reasonCodes: ['HOT_STREAK_REGRESSION_RISK'], beneficiaryOf: ['Star Out']},
    {gameId: 'g1', playerId: 'p3', playerName: 'Bench Guy', teamName: 'Boston Celtics', opponentName: 'Miami Heat', matchup: 'Boston Celtics @ Miami Heat', scheduledAt: '2026-12-21T01:00:00.000Z', expectedMinutes: 12, expectedTpa: 1.5, expectedTpp: 0.3, expectedTpm: 0.4, p1Plus: 0.3, p2Plus: 0.05, p3Plus: 0.01, p4Plus: 0, injuryStatus: 'available', reasonCodes: ['LOW_VOLUME']},
    {gameId: 'g1', playerId: 'p4', playerName: 'Out Man', teamName: 'Miami Heat', opponentName: 'Boston Celtics', matchup: 'Boston Celtics @ Miami Heat', scheduledAt: '2026-12-21T01:00:00.000Z', expectedMinutes: null, expectedTpa: 5, expectedTpm: 1.2, p1Plus: 0.7, p2Plus: 0.3, p3Plus: 0.1, p4Plus: 0.02, injuryStatus: 'out', injuryReport: {reportedStatus: 'out', shortComment: 'Knee'}, reasonCodes: ['INJURY_OUT']},
  ],
});

function loadTable() {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/specialist-table.js', 'utf8');
  const context = {PSLSpecialistModel: Model, esc: value => String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char])), TEAM_LIST: {basketball: []}, Date};
  vm.runInNewContext(`${source}; this.renderSpecialistTable = renderSpecialistTable;`, context);
  return context.renderSpecialistTable;
}

test('the table pins the player column, puts availability beside the name and keeps reasons out of the default columns', () => {
  const render = loadTable();
  const rows = Model.normalizeRows('three-pm', threePmResult());
  const prefs = Model.normalizePrefs('three-pm', null);
  const ui = {sort: 'expected', dir: 'desc', expanded: new Set(), prefs};
  const html = render('three-pm', Model.applyView(rows, ui), Model.columnsFor('three-pm', prefs), ui);
  assert.match(html, /<th class="l spec-pin" scope="col" aria-sort="none"><button[^>]*data-spec-sort="player"/);
  assert.match(html, /aria-sort="descending"><button type="button" class="sortbtn" data-spec-sort="expected">Exp 3PM ▼/);
  const curry = html.slice(html.indexOf('Stephen Curry') - 120, html.indexOf('Stephen Curry') + 260);
  assert.match(curry, /class="spec-name"[^>]*>Stephen Curry<\/button><span class="badge badge--caution">Questionable<\/span>/);
  assert.doesNotMatch(html, /OPPONENT_3PA_ALLOWANCE|Opponent allows more/, 'reasons live in the details row, not the table');
  assert.match(html, /spec-comfortable/);
  assert.match(html, /heat-5/);
});

test('an expanded row shows plain reasons and keeps raw codes in diagnostics', () => {
  const render = loadTable();
  const rows = Model.normalizeRows('three-pm', threePmResult());
  const prefs = {...Model.normalizePrefs('three-pm', null), density: 'compact'};
  const ui = {sort: 'expected', dir: 'desc', expanded: new Set([rows[0].key]), prefs};
  const html = render('three-pm', Model.applyView(rows, ui), Model.columnsFor('three-pm', prefs), ui);
  assert.match(html, /spec-compact/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(html, /<li>Opponent allows more three-point attempts<\/li>/);
  assert.match(html, /<details class="spec-diag"><summary>Diagnostics<\/summary><p><code>OPPONENT_3PA_ALLOWANCE<\/code>/);
  assert.match(html, /Curry \(elbow\) is questionable/);
  assert.match(html, /1\+<\/span><b>96\.4%/);
  assert.match(html, /28 of 54 three-pointers made, 51\.9%/, 'the last five shooting rate stays visible in the details');
});

test('an empty result says so instead of drawing an empty table', () => {
  const render = loadTable();
  const prefs = Model.normalizePrefs('three-pm', null);
  assert.match(render('three-pm', [], Model.columnsFor('three-pm', prefs), {sort: 'expected', dir: 'desc', expanded: new Set(), prefs}), /No players match/);
});

test('a cached changes comparison reloads after the specialist runs again, and does not loop', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/specialist-workspace.js', 'utf8');
  const start = source.indexOf('function specEnsureFreshChanges');
  const end = source.indexOf('async function loadSpecialistChanges');
  const calls = [];
  const context = {SPEC: {changes: {}}, season: '2026/27', report: {runId: 'run-1'}, setTimeout: fn => fn(), loadSpecialistChanges: (agent, options) => calls.push([agent, options])};
  context.specRequest = () => ({data: context.report});
  context.specSeason = () => context.season;
  vm.runInNewContext(`${source.slice(start, end)}; this.fresh = specEnsureFreshChanges;`, context);
  context.fresh('three-pm');
  assert.equal(calls.length, 0, 'nothing cached yet, nothing to refresh');
  context.SPEC.changes['three-pm'] = {status: 'ready', season: '2026/27', reportRunId: 'run-1'};
  context.fresh('three-pm');
  assert.equal(calls.length, 0, 'same run, cache is current');
  context.report = {runId: 'run-2'};
  context.fresh('three-pm');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['three-pm', {force: true}]], 'a new run reloads the comparison');
  context.SPEC.changes['three-pm'] = {status: 'loading', season: '2026/27', reportRunId: 'run-2'};
  context.fresh('three-pm');
  assert.equal(calls.length, 1, 'a request in flight is not duplicated');
  context.SPEC.changes['three-pm'] = {status: 'ready', season: '2026/27', reportRunId: 'run-2'};
  context.fresh('three-pm');
  assert.equal(calls.length, 1, 'once loaded for the current run it settles');
});

function loadWorkspace(extra = {}) {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/specialist-workspace.js', 'utf8');
  const stored = {};
  const calls = [];
  const context = {
    stored, calls, PSLSpecialistModel: Model, esc: value => String(value), URLSearchParams, setTimeout, syncViewUrl() {}, renderAiInsights() {}, seasonFor: () => '2026/27',
    window: {localStorage: {getItem: key => (key in stored ? stored[key] : null), setItem: (key, value) => { stored[key] = String(value); }}},
    state: {view: 'insights', sport: 'basketball', aiThreePm: {data: {runId: 'R1', result: {}}}, aiPf: {}},
    ...extra,
  };
  context.fetch = async url => { calls.push(String(url)); return {ok: true, json: async () => ({status: 'ok', latest: {runId: context.state.aiThreePm.data.runId}})}; };
  vm.runInNewContext(`${source}; this.load = loadSpecialistChanges; this.overview = specOverview; this.pfPerformance = specPfPerformance; this.SPEC = SPEC;`, context);
  return context;
}

test('a newer run makes the comparison the user last saw the baseline', async () => {
  const ctx = loadWorkspace();
  ctx.stored['psl-specialist-seen:three-pm'] = 'R0';
  await ctx.load('three-pm');
  assert.match(ctx.calls[0], /baseRunId=R0/, 'first visit compares with the run seen last time');
  assert.equal(ctx.stored['psl-specialist-seen:three-pm'], 'R1');
  ctx.state.aiThreePm.data.runId = 'R2';
  await ctx.load('three-pm', {force: true});
  assert.match(ctx.calls[1], /baseRunId=R1/, 'after a new run, the run just seen is the baseline');
  assert.equal(ctx.stored['psl-specialist-seen:three-pm'], 'R2');
  await ctx.load('three-pm', {force: true});
  assert.match(ctx.calls[2], /baseRunId=R1/, 'reloading the same run keeps the same baseline');
});

test('overview counts fall back to the candidate lists when the run has no count fields', () => {
  const ctx = loadWorkspace();
  const result = {projections: [{}, {}, {}], overCandidates: [{}], avoidHotStreaks: [{}, {}], injuryExcluded: [{}]};
  const html = ctx.overview('three-pm', {status: 'completed'}, result, {});
  const tile = label => html.match(new RegExp(`${label}</div><div class="v">([^<]*)<`))?.[1];
  assert.equal(tile('Players projected'), '3');
  assert.equal(tile('Top shooters'), '1');
  assert.equal(tile('Hot-streak warnings'), '2');
  assert.equal(tile('Injury excluded'), '1');
  const counted = ctx.overview('three-pm', {status: 'completed'}, {...result, overCandidatesCount: 50}, {});
  assert.match(counted, /Top shooters<\/div><div class="v">50</, 'a real count wins over the list');
});

test('the changes note says exactly what was left out when the list was capped', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/specialist-workspace.js', 'utf8');
  const start = source.indexOf('function omittedText');
  const end = source.indexOf('function specChanges');
  const context = {};
  vm.runInNewContext(`${source.slice(start, end)}; this.omittedText = omittedText;`, context);
  assert.equal(context.omittedText({changed: 20, added: 0, removed: 3}), '20 changed, 3 no longer projected');
  assert.equal(context.omittedText({changed: 0, added: 0, removed: 0}), 'none');
  assert.equal(context.omittedText(undefined), 'none');
});

test('an unsupported workspace section falls back to Projections and corrects the state', () => {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync('public/app/specialist-workspace.js', 'utf8');
  const start = source.indexOf('const SPEC_SECTIONS');
  const end = source.indexOf('const SPEC_NAMES');
  const syncs = [];
  const context = {state: {specialistSection: 'market'}, setTimeout: fn => fn(), syncViewUrl: () => syncs.push('sync')};
  vm.runInNewContext(`${source.slice(start, end)}\n${source.slice(source.indexOf('function specActiveSection'), source.indexOf('/* ---- Sections ---- */'))}; this.active = specActiveSection;`, context);
  assert.equal(context.active('three-pm'), 'market');
  assert.equal(context.state.specialistSection, 'market');
  assert.equal(syncs.length, 0);
  assert.equal(context.active('pf'), 'projections');
  assert.equal(context.state.specialistSection, 'projections', 'the stored section follows what is shown');
  assert.equal(syncs.length, 1);
});

test('the Personal Fouls overview keeps the questionable and excluded counts and the coverage note', () => {
  const ctx = loadWorkspace();
  const result = {analyzed: 332, highFoulCandidatesCount: 51, questionableCount: 27, injuryExcludedCount: 41, coverage: {historyRows: 9000, foulRows: 8500}};
  const html = ctx.overview('pf', {status: 'completed'}, result, {});
  const tile = label => html.match(new RegExp(`${label}</div><div class="v">([^<]*)<`))?.[1];
  assert.equal(tile('Questionable'), '27');
  assert.equal(tile('Excluded \\(out\\)'), '41');
  assert.match(html, /PF history coverage: 8500 of 9000 played rows\./);
});

test('the Personal Fouls performance section shows the settled forecast ledger by version', () => {
  const ctx = loadWorkspace({state: {view: 'insights', sport: 'basketball', aiPf: {}, aiPfPerformance: {byModelVersion: {2: {forecasts: 100, settled: 40, pending: 55, dnp: 3, injuryExcluded: 2, mae: 1.1234, thresholds: {p3Plus: {brier: 0.2101}, p4Plus: {brier: null}}}}, truncated: true, evaluationLimit: 500, totalUnique: 900}}});
  const html = ctx.pfPerformance();
  assert.match(html, /<td class="l">v2<\/td><td>100<\/td><td>40<\/td><td>55<\/td><td>3<\/td><td>2<\/td><td>1\.123<\/td><td>0\.2101<\/td><td>n\/a<\/td>/);
  assert.match(html, /truncated at 500 of 900 unique forecasts/);
  const empty = loadWorkspace({state: {view: 'insights', sport: 'basketball', aiPf: {}, aiPfPerformance: null}}).pfPerformance();
  assert.match(empty, /Performance loads with the PF report/);
});

test('the Personal Fouls questionable count is derived from the projections when the run has no count', () => {
  const ctx = loadWorkspace();
  const html = ctx.overview('pf', {status: 'completed'}, {projections: [{injuryStatus: 'questionable'}, {injuryStatus: 'questionable'}, {injuryStatus: 'available'}]}, {});
  assert.equal(html.match(/Questionable<\/div><div class="v">([^<]*)</)?.[1], '2');
});
