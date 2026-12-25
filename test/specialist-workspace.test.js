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
  const source = ['ai-stat-specialists.js', 'specialist-table.js', 'specialist-workspace.js'].map(file => require('node:fs').readFileSync(`public/app/${file}`, 'utf8')).join('\n');
  const stored = {};
  const calls = [];
  const context = {
    stored, calls, PSLSpecialistModel: Model, esc: value => String(value), insightTime: iso => `at ${iso}`, URLSearchParams, setTimeout, syncViewUrl() {}, renderAiInsights() {}, seasonFor: () => '2026/27',
    window: {localStorage: {getItem: key => (key in stored ? stored[key] : null), setItem: (key, value) => { stored[key] = String(value); }}},
    state: {view: 'insights', sport: 'basketball', aiThreePm: {data: {runId: 'R1', result: {}}}, aiPf: {}},
    ...extra,
  };
  context.fetch = async url => { calls.push(String(url)); return {ok: true, json: async () => ({status: 'ok', latest: {runId: context.state.aiThreePm.data.runId}})}; };
  vm.runInNewContext(`${source}; this.load = loadSpecialistChanges; this.overview = specOverview; this.pfPerformance = specPfPerformance; this.SPEC = SPEC; this.active = specActiveSection; this.render = renderSpecialistWorkspace; this.loadStat = loadStatSpecialist; this.runStat = runStatSpecialist; this.ensureStat = ensureStatSpecialist; this.statRequest = statRequest;`, context);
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
  const syncs = [];
  const context = loadWorkspace({state: {specialistSection: 'market'}, setTimeout: fn => fn(), syncViewUrl: () => syncs.push('sync')});
  assert.equal(context.active('three-pm'), 'market');
  assert.equal(context.state.specialistSection, 'market');
  assert.equal(syncs.length, 0);
  assert.equal(context.active('pf'), 'projections');
  assert.equal(context.state.specialistSection, 'projections', 'the stored section follows what is shown');
  assert.equal(syncs.length, 1);
  context.state.specialistSection = 'performance';
  assert.equal(context.active('points'), 'projections', 'a stat specialist has no accuracy record to open');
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

/* ---- The six stat specialists ---- */

const HOUR = 3600000;
const statBody = ({stat = 'points', agoHours = 1, tipOffInHours = 5, runId = 'S1', ...extra} = {}) => {
  const iso = offset => new Date(Date.now() + offset * HOUR).toISOString();
  const row = (playerId, more = {}) => ({gameId: 'g1', playerId, playerName: `Player ${playerId}`, teamName: 'Boston Celtics', opponentName: 'Miami Heat', matchup: 'Boston Celtics @ Miami Heat', scheduledAt: iso(tipOffInHours), injuryStatus: null, expectedMinutes: 34, adjustedRatePerMinute: 0.7, expectedValue: 23.8, probabilities: {p10Plus: 0.98, p20Plus: 0.7}, last5: {values: [20, 31]}, reasonCodes: ['HIGH_RATE'], ...more});
  return {runId, agentVersion: '1', status: 'completed', startedAt: iso(-agoHours), completedAt: iso(-agoHours), stat, asOf: iso(-agoHours), shadowOnly: true, oddsFree: true, horizonHours: 24, coverage: {games: 1}, analyzed: 2,
    shortlistThreshold: 20, shortlistMinProb: 0.5, shortlist: [row('a')], excluded: [], projections: [row('a'), row('b', {injuryStatus: 'questionable'})], ...extra};
};
async function openStat(body, {section, stat = 'points'} = {}) {
  const ctx = loadWorkspace({state: {view: 'insights', sport: 'basketball', aiThreePm: {data: {runId: 'R1'}}, aiPf: {}, specialistSection: section}});
  ctx.fetch = async (url, options) => { ctx.calls.push([String(url), options]); return {ok: true, json: async () => body}; };
  await ctx.loadStat(stat);
  return ctx;
}

test('a stat specialist opens on the shared table with its own columns and thresholds', async () => {
  const ctx = await openStat(statBody());
  assert.match(ctx.calls[0][0], /^\/api\/agents\/basketball-specialists\?sport=basketball&stat=points&season=2026%2F27$/);
  const html = ctx.render('points');
  assert.match(html, /data-spec-agent="points"/);
  assert.match(html, /Player a/);
  assert.match(html, /at Heat/, 'an away game reads as one');
  assert.match(html, /Exp PTS/);
  assert.deepEqual([...html.matchAll(/data-spec-threshold="(\d+)"/g)].map(match => Number(match[1])), [10, 15, 20, 25, 30, 35]);
  assert.deepEqual([...html.matchAll(/data-spec-section="([a-z]+)"/g)].map(match => match[1]), ['overview', 'projections', 'changes', 'model']);
});

test('a stat specialist says in every section that it has no accuracy record', async () => {
  for (const section of ['overview', 'projections', 'changes', 'model']) {
    const html = (await openStat(statBody(), {section})).render('points');
    assert.match(html, /No accuracy record yet\. These forecasts have not been checked against results\./, section);
  }
  const ctx = loadWorkspace({state: {view: 'insights', sport: 'basketball', aiThreePm: {data: {hasRun: true, runId: 'R1', completedAt: new Date().toISOString(), result: {}}}, aiPf: {}}});
  assert.doesNotMatch(ctx.render('three-pm'), /No accuracy record/, '3PM has one');
});

test('every specialist shows how old its latest run is, and an old one is marked out of date', async () => {
  const fresh = (await openStat(statBody({agoHours: 2}))).render('points');
  assert.match(fresh, /Last run 2h ago/);
  assert.doesNotMatch(fresh, /Out of date/);
  const old = (await openStat(statBody({agoHours: 96, tipOffInHours: -80}))).render('points');
  assert.match(old, /Out of date/);
  assert.match(old, /Last run 4d ago/);
  assert.match(old, /Every game in it has started, so these are not current projections\./);
  const row = {gameId: 'g', playerId: 'p', playerName: 'P', expectedTpm: 1, expectedPersonalFouls: 1, scheduledAt: new Date(Date.now() - HOUR).toISOString()};
  const data = {hasRun: true, status: 'completed', runId: 'R', completedAt: new Date(Date.now() - 30 * HOUR).toISOString(), result: {projections: [row]}};
  const both = loadWorkspace({state: {view: 'insights', sport: 'basketball', aiThreePm: {data}, aiPf: {data}}});
  for (const agent of ['three-pm', 'pf']) assert.match(both.render(agent), /Out of date[\s\S]*Last run 1d ago/, agent);
});

test('a run part way through its games says how many have started', async () => {
  const body = statBody();
  body.projections.push({...body.projections[0], gameId: 'g0', playerId: 'z', scheduledAt: new Date(Date.now() - HOUR).toISOString()});
  assert.match((await openStat(body)).render('points'), /1 of 2 games have started\./);
});

test('the stat overview counts what the run holds and explains the shortlist', async () => {
  const html = (await openStat(statBody(), {section: 'overview'})).render('points');
  const tile = label => html.match(new RegExp(`${label}</div><div class="v">([^<]*)<`))?.[1];
  assert.deepEqual(['Games covered', 'Players projected', 'Shortlisted', 'Questionable', 'Excluded \\(out\\)'].map(tile), ['1', '2', '1', '1', '0']);
  assert.match(html, /at least a 50% chance of 20\+/);
  assert.match(html, /<button[^>]*data-insights-stat-run="points"[^>]*>Run Points Specialist</);
});

test('a run that failed or never happened is not described as an empty slate', async () => {
  const failed = (await openStat({runId: 'S9', status: 'failed', startedAt: new Date().toISOString(), completedAt: new Date().toISOString()})).render('points');
  assert.match(failed, /The latest run did not finish/);
  assert.doesNotMatch(failed, /found no upcoming players/);
  const never = (await openStat({status: 'none', stat: 'points', projections: [], shortlist: [], excluded: []})).render('points');
  assert.match(never, /No run yet/);
});

test('running a stat specialist posts the stat and shows the new run', async () => {
  const ctx = await openStat(statBody({runId: 'S1'}), {stat: 'rebounds'});
  ctx.fetch = async (url, options) => { ctx.calls.push([String(url), options]); return {ok: true, json: async () => statBody({runId: 'S2', stat: 'rebounds'})}; };
  await ctx.runStat('rebounds');
  const [url, options] = ctx.calls.at(-1);
  assert.equal(url, '/api/agents/basketball-specialists');
  assert.deepEqual([options.method, JSON.parse(options.body)], ['POST', {sport: 'basketball', stat: 'rebounds', season: '2026/27', horizonHours: 24}]);
  assert.equal(ctx.statRequest('rebounds').data.runId, 'S2');
  assert.equal(ctx.statRequest('points').data, null, 'each stat keeps its own report');
});

test('a late answer for an old season never replaces the one on screen, and a failed refresh keeps the last report', async () => {
  let season = '2025/26';
  const waiting = [];
  const ctx = loadWorkspace({seasonFor: () => season});
  ctx.fetch = url => new Promise(resolve => waiting.push(body => resolve({ok: !body.error, status: 500, json: async () => body})));
  const first = ctx.loadStat('points');
  season = '2026/27';
  const second = ctx.loadStat('points');
  waiting[1](statBody({runId: 'NEW'}));
  await second;
  waiting[0](statBody({runId: 'OLD'}));
  await first;
  assert.deepEqual([ctx.statRequest('points').season, ctx.statRequest('points').data.runId], ['2026/27', 'NEW']);
  const third = ctx.loadStat('points');
  waiting[2]({error: 'database is busy'});
  await third;
  assert.deepEqual([ctx.statRequest('points').error, ctx.statRequest('points').data.runId], ['database is busy', 'NEW']);
});

test('opening by link loads a stat report once', async () => {
  const ctx = await openStat(statBody());
  await ctx.ensureStat('points');
  assert.equal(ctx.calls.length, 1, 'it is already loaded');
  await ctx.ensureStat('blocks');
  assert.match(ctx.calls[1][0], /stat=blocks/);
});
