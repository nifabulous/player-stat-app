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

test('every reason code in use has a plain sentence and unknown codes fall back to readable text', () => {
  const inUse = ['OPPONENT_3PA_ALLOWANCE', 'INJURY_QUESTIONABLE', 'INJURY_OUT', 'TEAMMATE_OUT_CONTEXT', 'TEAMMATE_ABSENCE_MEASURED', 'BUY_LOW_COLD_STREAK', 'VOLUME_SURGE', 'HOT_STREAK_REGRESSION_RISK', 'LOW_SAMPLE_SIZE', 'LOW_VOLUME', 'MINUTES_INCREASE', 'MINUTES_REDUCTION', 'DEFENSIVE_ROLE_CHANGE',
    'FOUL_TROUBLE_RISK', 'HIGH_CONTACT_MATCHUP', 'HIGH_FOUL_DRAW_OPPONENT', 'LOW_FOUL_DRAW_OPPONENT', 'HIGH_FOUL_RATE', 'LOW_FOUL_RATE', 'MISSING_PF_HISTORY', 'RECENT_FOUL_DECLINE', 'RECENT_FOUL_SPIKE'];
  for (const code of inUse) {
    const text = Model.reasonText(code);
    assert.ok(text.length > 8, code);
    assert.doesNotMatch(text, /_|[A-Z]{3,}/, `${code} is not shown as a code`);
    assert.doesNotMatch(text, /[·–—]/, code);
  }
  assert.equal(Model.reasonText('OPPONENT_3PA_ALLOWANCE'), 'Opponent allows more three-point attempts');
  assert.equal(Model.reasonText('INJURY_QUESTIONABLE'), 'Questionable for this game');
  assert.equal(Model.reasonText('LOW_SAMPLE_SIZE'), 'Limited playing history');
  assert.equal(Model.reasonText('SOME_NEW_SIGNAL'), 'Some new signal');
});

test('3PM rows are normalised with flags, thresholds and availability', () => {
  const rows = Model.normalizeRows('three-pm', threePmResult());
  assert.equal(rows.length, 4);
  const curry = rows.find(row => row.playerId === 'p1');
  assert.deepEqual([curry.minutes, curry.volume, curry.expected], [27.88, 10.2, 4.097]);
  assert.equal(curry.probs[2], 0.866);
  assert.equal(curry.status, 'questionable');
  assert.equal(curry.report.comment, 'Curry (elbow) is questionable');
  assert.deepEqual(curry.reasons.map(reason => reason.text), ['Opponent allows more three-point attempts', 'Questionable for this game']);
  assert.deepEqual(curry.last5, [9, 6, 3, 8, 2]);
  assert.deepEqual(curry.l5, {attempts: 54, made: 28, rate: 0.5185});
  assert.equal(curry.flags.top, true);
  assert.equal(curry.flags.concern, true);
  assert.equal(rows.find(row => row.playerId === 'p2').flags.hot, true);
  assert.equal(rows.find(row => row.playerId === 'p4').flags.excluded, true);
  assert.equal(rows.find(row => row.playerId === 'p4').minutes, null);
});

test('3PM rows fall back to the candidate lists when the run has no projections array', () => {
  const rows = Model.normalizeRows('three-pm', {overCandidates: [{gameId: 'g', playerId: 'a', playerName: 'A', expectedTpm: 1}], avoidHotStreaks: [{gameId: 'g', playerId: 'a', playerName: 'A', expectedTpm: 1}, {gameId: 'g', playerId: 'b', playerName: 'B', expectedTpm: 2}]});
  assert.deepEqual(rows.map(row => row.playerId).sort(), ['a', 'b']);
});

test('players that appear only in a side list are kept alongside the projections', () => {
  const rows = Model.normalizeRows('three-pm', {
    projections: [{gameId: 'g', playerId: 'a', playerName: 'A', expectedTpm: 1}],
    overCandidates: [{gameId: 'g', playerId: 'a', playerName: 'A', expectedTpm: 1}, {gameId: 'g', playerId: 'only-top', playerName: 'Only Top', expectedTpm: 3}],
    injuryExcluded: [{gameId: 'g', playerId: 'only-out', playerName: 'Only Out', injuryStatus: 'out', reasonCodes: ['INJURY_OUT']}],
  });
  assert.deepEqual(rows.map(row => row.playerId).sort(), ['a', 'only-out', 'only-top']);
  assert.equal(rows.find(row => row.playerId === 'only-top').flags.top, true);
  assert.equal(rows.find(row => row.playerId === 'only-out').flags.excluded, true);
  assert.equal(rows.filter(row => row.playerId === 'a').length, 1, 'no duplicates');
});

test('Personal Fouls rows use the PF fields and thresholds', () => {
  const rows = Model.normalizeRows('pf', {
    highFoulCandidates: [{gameId: 'g', playerId: 'a'}], lowFoulCandidates: [{gameId: 'g', playerId: 'b'}], injuryExcluded: [],
    projections: [
      {gameId: 'g', playerId: 'a', playerName: 'Fouler', teamName: 'T1', opponentName: 'T2', expectedMinutes: 30, foulsPer36: 4.1, expectedPersonalFouls: 3.2, probabilities: {p2Plus: 0.9, p3Plus: 0.7, p4Plus: 0.4, p5Plus: 0.15, p6Plus: 0.04}, injuryStatus: 'available', reasonCodes: ['HIGH_FOUL_RATE']},
      {gameId: 'g', playerId: 'b', playerName: 'Clean', teamName: 'T2', opponentName: 'T1', expectedMinutes: 20, foulsPer36: 1.5, expectedPersonalFouls: 1.1, probabilities: {p2Plus: 0.3, p3Plus: 0.1, p4Plus: 0.02, p5Plus: 0, p6Plus: 0}, injuryStatus: 'questionable', reasonCodes: ['LOW_FOUL_RATE']},
    ],
  });
  assert.deepEqual([rows[0].expected, rows[0].volume, rows[0].probs[4], rows[0].probs[6]], [3.2, 4.1, 0.4, 0.04]);
  assert.equal(rows[0].flags.top, true);
  assert.equal(rows[1].flags.low, true);
  assert.equal(rows[1].flags.concern, true);
});

test('availability falls back to the injury report when the normalised status is missing', () => {
  const rows = Model.normalizeRows('three-pm', {projections: [
    {gameId: 'g', playerId: 'a', playerName: 'A', injuryReport: {reportedStatus: 'Day-To-Day', shortComment: 'Ankle'}, reasonCodes: []},
    {gameId: 'g', playerId: 'b', playerName: 'B', injuryStatus: 'available', injuryReport: {reportedStatus: 'out'}, reasonCodes: []},
    {gameId: 'g', playerId: 'c', playerName: 'C', injuryReport: {reportedStatus: 'out'}, reasonCodes: []},
  ]});
  const byId = id => rows.find(row => row.playerId === id);
  assert.equal(byId('a').status, 'day-to-day');
  assert.equal(byId('a').flags.concern, true);
  assert.equal(Model.availabilityBadge(byId('a').status).label, 'Day to day');
  assert.equal(byId('b').status, 'available', 'the normalised status wins');
  assert.equal(byId('c').status, 'out');
  assert.equal(byId('c').flags.excluded, true);
});

test('Personal Fouls rows carry the last five games of fouls', () => {
  const [row] = Model.normalizeRows('pf', {projections: [{gameId: 'g', playerId: 'a', playerName: 'A', lastFiveFouls: [3, 2, 4, 1, 3], probabilities: {p1Plus: 0.99}, reasonCodes: []}]});
  assert.deepEqual(row.last5, [3, 2, 4, 1, 3]);
  assert.equal(row.probs[1], 0.99, 'PF now has a 1+ threshold');
  assert.ok(Model.columnsFor('pf', {density: 'comfortable', threshold: 4, hidden: []}).some(column => column.id === 'last5'));
});

test('filters count and select rows per specialist', () => {
  const rows = Model.normalizeRows('three-pm', threePmResult());
  const counts = Model.filterCounts('three-pm', rows);
  assert.deepEqual(counts, {all: 4, top: 1, concern: 1, excluded: 1, hot: 1, watch: 0});
  assert.deepEqual(Model.filtersFor('three-pm').map(filter => filter.id), ['all', 'top', 'concern', 'excluded', 'hot', 'watch']);
  assert.deepEqual(Model.filtersFor('pf').map(filter => filter.id), ['all', 'top', 'low', 'concern', 'excluded', 'watch']);
  assert.deepEqual(Model.applyView(rows, {filter: 'concern'}).map(row => row.playerId), ['p1']);
  assert.deepEqual(Model.applyView(rows, {filter: 'excluded'}).map(row => row.playerId), ['p4']);
  assert.equal(Model.applyView(rows, {filter: 'unknown'}).length, 4);
});

test('search covers the whole table: names, teams, status, reasons and report notes', () => {
  const rows = Model.normalizeRows('three-pm', threePmResult());
  const find = query => Model.applyView(rows, {query}).map(row => row.playerId);
  assert.deepEqual(find('curry'), ['p1']);
  assert.deepEqual(find('celtics').sort(), ['p2', 'p3', 'p4']);
  assert.deepEqual(find('questionable'), ['p1']);
  assert.deepEqual(find('cool'), ['p2'], 'reason text is searched, not only codes');
  assert.deepEqual(find('hot streak regression'), ['p2'], 'codes are searched too');
  assert.deepEqual(find('knee'), ['p4']);
  assert.deepEqual(find('  '), ['p1', 'p2', 'p4', 'p3'], 'a blank search keeps every row in the default order');
  assert.deepEqual(find('star out'), ['p2'], 'beneficiary names are searched');
  assert.deepEqual(find('p3'), ['p3'], 'the player id is searched too, as the old table did');
});

test('sorting handles numbers, text, missing values and thresholds', () => {
  const rows = Model.normalizeRows('three-pm', threePmResult());
  const ids = sort => Model.applyView(rows, sort).map(row => row.playerId);
  assert.deepEqual(ids({sort: 'expected', dir: 'desc'}), ['p1', 'p2', 'p4', 'p3']);
  assert.deepEqual(ids({sort: 'expected', dir: 'asc'}), ['p3', 'p4', 'p2', 'p1']);
  assert.deepEqual(ids({sort: 'player', dir: 'asc'}), ['p3', 'p2', 'p4', 'p1']);
  assert.deepEqual(ids({sort: 'minutes', dir: 'desc'}), ['p2', 'p1', 'p3', 'p4'], 'missing values sort last in both directions');
  assert.deepEqual(ids({sort: 'minutes', dir: 'asc'}), ['p3', 'p1', 'p2', 'p4']);
  assert.deepEqual(ids({sort: 'p3', dir: 'desc'}), ['p1', 'p2', 'p4', 'p3']);
  assert.deepEqual(ids({}), ['p1', 'p2', 'p4', 'p3'], 'the default is expected value, highest first');
});

test('column preferences are validated per specialist and the player column is always shown', () => {
  const prefs = Model.normalizePrefs('three-pm', {density: 'wild', threshold: 9, hidden: ['rate', 'player', 'bogus', 'opponent']});
  assert.deepEqual(prefs, {density: 'comfortable', threshold: 2, hidden: ['rate', 'opponent']});
  assert.deepEqual(Model.normalizePrefs('pf', {threshold: 5, density: 'compact'}), {density: 'compact', threshold: 5, hidden: Model.defaultHidden('pf')});
  assert.deepEqual(Model.normalizePrefs('three-pm', null), {density: 'comfortable', threshold: 2, hidden: Model.defaultHidden('three-pm')});
  const columns = Model.columnsFor('three-pm', Model.normalizePrefs('three-pm', null));
  assert.equal(columns[0].id, 'player');
  assert.ok(columns.some(column => column.id === 'threshold' && column.label === '2+'));
  assert.ok(!columns.some(column => column.id === 'all-thresholds'));
  const wide = Model.columnsFor('three-pm', {density: 'compact', threshold: 3, hidden: []});
  assert.deepEqual(wide.filter(column => /^p\d$/.test(column.id)).map(column => column.label), ['1+', '2+', '3+', '4+']);
  assert.ok(!wide.some(column => column.id === 'threshold'), 'the single threshold column gives way to the full set');
  assert.ok(wide.some(column => column.id === 'l5rate' && column.label === 'Last 5 3P%'), 'the hot-streak diagnostic is available as a column');
  assert.ok(!columns.some(column => column.id === 'l5rate'), 'and hidden by default');
  assert.deepEqual(Model.thresholdsFor('three-pm'), [1, 2, 3, 4]);
  assert.deepEqual(Model.thresholdsFor('pf'), [1, 2, 3, 4, 5, 6]);
});

test('availability badges say it in words and available players get none', () => {
  assert.deepEqual(Model.availabilityBadge('questionable'), {label: 'Questionable', tone: 'caution'});
  assert.deepEqual(Model.availabilityBadge('out'), {label: 'Out', tone: 'bad'});
  assert.deepEqual(Model.availabilityBadge('doubtful'), {label: 'Doubtful', tone: 'caution'});
  assert.deepEqual(Model.availabilityBadge('day-to-day'), {label: 'Day to day', tone: 'caution'});
  assert.equal(Model.availabilityBadge('available'), null);
  assert.equal(Model.availabilityBadge(null), null);
});

test('probability heat is neutral steps and formatting never turns missing into zero', () => {
  assert.equal(Model.heatStep(null), -1);
  assert.equal(Model.heatStep(0), 0);
  assert.equal(Model.heatStep(0.5), 3);
  assert.equal(Model.heatStep(1), 5);
  assert.equal(Model.pct(null), 'n/a');
  assert.equal(Model.pct(undefined), 'n/a');
  assert.equal(Model.pct(0), '0.0%');
  assert.equal(Model.pct(0.8661), '86.6%');
  assert.equal(Model.num(null, 2), 'n/a');
  assert.equal(Model.num(0, 2), '0.00');
  assert.equal(Model.num(4.097, 2), '4.10');
});

test('nicknames shorten team names for the table', () => {
  assert.equal(Model.nickname('Golden State Warriors'), 'Warriors');
  assert.equal(Model.nickname('Portland Trail Blazers'), 'Blazers');
  assert.equal(Model.nickname(''), 'n/a');
});

test('tip-off times are shown in Lagos time', () => {
  assert.equal(Model.timeWat('2026-12-21T01:00:00.000Z'), '02:00');
  assert.equal(Model.timeWat('2026-12-20T23:30:00.000Z'), '00:30');
  assert.equal(Model.timeWat(null), 'n/a');
});

/* ---- The six stat specialists ---- */

const {BASKETBALL_STAT_SPECS, listSupportedStats} = require('../server/agents/basketball-stat-specs');
const STATS = listSupportedStats();

// The shape GET /api/agents/basketball-specialists?stat=points answers with: the run and its result in one object.
const pointsReport = () => ({
  runId: 'run-1', agentName: 'pts-specialist', agentVersion: '1', status: 'completed', sport: 'basketball', season: '2026/27',
  startedAt: '2026-12-21T22:05:45.483Z', completedAt: '2026-12-21T22:05:48.156Z', stat: 'points', label: 'Points', shadowOnly: true, oddsFree: true,
  asOf: '2026-12-21T22:05:45.483Z', coverage: {games: 2}, analyzed: 3, shortlistThreshold: 20, shortlistMinProb: 0.5,
  shortlist: [{gameId: 'g1', playerId: 'a'}], excluded: [{gameId: 'g1', playerId: 'c'}],
  projections: [
    {gameId: 'g1', playerId: 'a', playerName: 'Scorer', position: 'PG', teamName: 'Boston Celtics', opponentName: 'Miami Heat', matchup: 'Boston Celtics @ Miami Heat', scheduledAt: '2026-12-22T01:00:00.000Z', injuryStatus: null, games: 25, expectedMinutes: 36, adjustedRatePerMinute: 0.75, opponentFactor: 1.05, expectedValue: 27, probabilities: {p5Plus: 1, p10Plus: 0.99, p15Plus: 0.95, p20Plus: 0.85, p25Plus: 0.6, p30Plus: 0.33, p35Plus: 0.14}, last5: {games: 5, mean: 28, values: [31, 25, 28, 22, 34]}, reasonCodes: ['HIGH_RATE', 'FAVORABLE_OPPONENT_MATCHUP'], conditionalMinutes: 35, participationProb: 1, rotationRole: 'starter'},
    {gameId: 'g2', playerId: 'b', playerName: 'Doubt', teamName: 'Miami Heat', opponentName: 'Boston Celtics', scheduledAt: '2026-12-22T03:00:00.000Z', injuryStatus: 'questionable', expectedMinutes: 20, adjustedRatePerMinute: 0.4, expectedValue: 8, probabilities: {p10Plus: 0.3, p20Plus: 0.01}, last5: {values: []}, reasonCodes: ['INJURY_QUESTIONABLE']},
    {gameId: 'g1', playerId: 'c', playerName: 'Hurt', teamName: 'Miami Heat', opponentName: 'Boston Celtics', scheduledAt: '2026-12-22T01:00:00.000Z', injuryStatus: 'out', expectedMinutes: 0, adjustedRatePerMinute: 0.5, expectedValue: 0, probabilities: {p10Plus: 0, p20Plus: 0}, last5: {values: [10]}, reasonCodes: ['INJURY_OUT']},
  ],
});

test('the page and the server agree on the six: names, thresholds and the shortlist threshold', () => {
  assert.deepEqual(Object.keys(Model.AGENTS), ['three-pm', ...STATS, 'pf']);
  for (const stat of STATS) {
    const spec = BASKETBALL_STAT_SPECS[stat];
    assert.equal(Model.AGENTS[stat].label, spec.label);
    assert.deepEqual(Model.thresholdsFor(stat), [...spec.milestones], stat);
    assert.ok(spec.milestones.every(threshold => spec.thresholds.includes(threshold)), `${stat} shows only thresholds the model computes`);
    assert.equal(Model.normalizePrefs(stat, null).threshold, spec.shortlistThreshold, `${stat} opens on the shortlist threshold`);
    assert.ok(spec.milestones.length <= 6, `${stat} threshold buttons fit a phone`);
  }
});

test('stat rows use the stat fields, the shortlist and the last five games', () => {
  const {result} = Model.normalizeReport('points', pointsReport());
  const rows = Model.normalizeRows('points', result, new Set(['b']));
  const byId = id => rows.find(row => row.playerId === id);
  assert.deepEqual([byId('a').expected, byId('a').volume, byId('a').minutes, byId('a').probs[20], byId('a').probs[35]], [27, 27, 36, 0.85, 0.14]);
  assert.equal(byId('a').rate, null, 'a shooting rate belongs to 3PM only');
  assert.deepEqual(byId('a').last5, [31, 25, 28, 22, 34]);
  assert.equal(byId('b').probs[25], null, 'a threshold the run did not store stays missing');
  assert.deepEqual(rows.map(row => [row.playerId, row.flags.top, row.flags.concern, row.flags.excluded, row.flags.watch]), [['a', true, false, false, false], ['b', false, true, false, true], ['c', false, false, true, false]]);
  assert.deepEqual(Model.filtersFor('points').map(filter => filter.id), ['all', 'top', 'concern', 'excluded', 'watch']);
  assert.deepEqual(Model.columnsFor('points', Model.normalizePrefs('points', null)).map(column => column.label), ['Player', 'Opponent', 'Min', 'PTS per 36', 'Exp PTS', '20+']);
  assert.ok(!Model.optionalColumns('points').some(column => /3P/.test(column.label)));
});

test('two digit thresholds sort and survive a link', () => {
  const rows = Model.normalizeRows('points', Model.normalizeReport('points', pointsReport()).result);
  assert.deepEqual(Model.applyView(rows, {sort: 'p20', dir: 'desc'}).map(row => row.playerId), ['a', 'b', 'c']);
  assert.deepEqual(Model.applyView(rows, {sort: 'p20', dir: 'asc'}).map(row => row.playerId), ['c', 'b', 'a']);
  assert.equal(Model.normalizeView('points', {sort: 'p20'}).sort, 'p20');
  assert.equal(Model.normalizeView('points', {sort: 'p2'}).sort, 'expected', 'a threshold from another specialist falls back');
  assert.equal(Model.normalizeView('steals', {sort: 'p20'}).sort, 'expected');
});

test('a stat report takes the shape the other two specialists already have', () => {
  const report = Model.normalizeReport('points', pointsReport());
  assert.deepEqual([report.hasRun, report.runId, report.status, report.agentVersion, report.completedAt], [true, 'run-1', 'completed', '1', '2026-12-21T22:05:48.156Z']);
  assert.equal(report.result.analyzed, 3);
  const none = Model.normalizeReport('points', {status: 'none', stat: 'points', projections: [], shortlist: [], excluded: []});
  assert.deepEqual([none.hasRun, none.status, none.runId, none.completedAt], [false, 'never-run', null, null]);
  const pf = {hasRun: true, result: {}};
  assert.equal(Model.normalizeReport('pf', pf), pf, 'the other two pass through untouched');
});

test('every reason the stat model gives has a plain sentence', () => {
  const source = require('node:fs').readFileSync('server/agents/basketball-stat-model.js', 'utf8');
  const codes = [...source.matchAll(/codes\.push\('([A-Z_]+)'\)/g)].map(match => match[1]);
  assert.ok(codes.length >= 10);
  for (const code of codes) {
    assert.ok(Model.REASON_TEXT[code], `${code} has its own text`);
    assert.doesNotMatch(Model.REASON_TEXT[code], /[·–—_]/, code);
  }
});

test('each specialist lists only the sections its report supports', () => {
  const ids = agent => Model.sectionsFor(agent).map(section => section.id);
  assert.deepEqual(ids('three-pm'), ['overview', 'projections', 'changes', 'market', 'performance', 'model']);
  assert.deepEqual(ids('pf'), ['overview', 'projections', 'changes', 'performance', 'model']);
  for (const stat of STATS) assert.deepEqual(ids(stat), ['overview', 'projections', 'changes', 'model'], stat);
  assert.deepEqual(Object.values(Model.AGENTS).filter(agent => !agent.scored).map(agent => agent.key), STATS, 'only the six have no accuracy record');
});

test('a run is out of date once every game in it has started', () => {
  const report = Model.normalizeReport('points', pointsReport());
  const rows = Model.normalizeRows('points', report.result);
  const at = iso => Model.runFreshness(report, rows, Date.parse(iso));
  assert.deepEqual(at('2026-12-21T23:05:48.156Z'), {age: '1h ago', games: 2, started: 0, past: false});
  assert.deepEqual(at('2026-12-22T01:00:00.000Z'), {age: '2h ago', games: 2, started: 1, past: false}, 'tip-off itself counts as started');
  assert.deepEqual(at('2026-12-25T06:00:00.000Z'), {age: '3d ago', games: 2, started: 2, past: true});
  assert.deepEqual(Model.runFreshness({completedAt: '2026-12-24T07:00:00.000Z'}, [], Date.parse('2026-12-25T07:00:00.000Z')), {age: '1d ago', games: 0, started: 0, past: false}, 'a run that found no games has nothing to expire');
  assert.equal(Model.runFreshness({hasRun: false, completedAt: null}, [], Date.now()), null);
});

test('a status the injury feed could not state is never shown as the word unknown', () => {
  assert.deepEqual(Model.availabilityBadge('unknown'), {label: 'Status n/a', tone: 'caution'});
});
