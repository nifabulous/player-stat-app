'use strict';

// F05 goal kick markets: SportyBet mapping, the forecast and its data gate, probabilities and settlement.

const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {importSourceSeason} = require('../server/football-linking');
const {writeMatchTeamStats} = require('../server/football-team-stats');
const {forecastGoalKicks, MIN_COMPETITION_MATCHES} = require('../server/football-goal-kicks');
const {modelProbabilityForQuote} = require('../server/football-quote-model');
const {importFootballMarketQuotes} = require('../server/football-market-quotes');
const {evaluateFootballMarketQuotes, familyFor} = require('../server/football-market-evaluation');
const {EXTRA_MARKET_IDS, normalizeSportyBetMarketQuotes} = require('../server/providers/sportybet-football');

// Migration 033 adds these columns when the database opens. Dropping them rebuilds a database from before it.
function beforeGoalKickMigration(db) {
  for (const column of ['goal_kicks', 'throw_ins', 'goal_kicks_captured_at']) {
    db.exec(`ALTER TABLE football_match_team_stats DROP COLUMN ${column}`);
  }
  return db;
}
const NOW = () => '2026-12-18T12:00:00.000Z';

// Market shapes observed on a live SportyBet event (Brentford v Newcastle, 2026-12-18).
const sportyEvent = {
  eventId: 'sr:match:72221500', homeTeamName: 'Brentford', awayTeamName: 'Newcastle',
  markets: [
    {id: '900622', desc: 'Goal Kicks Over/Under', specifier: 'total=17.5', outcomes: [
      {id: '12', desc: 'Over 17.5', odds: '2.00', isActive: 1}, {id: '13', desc: 'Under 17.5', odds: '1.69', isActive: 1}]},
    {id: '900623', desc: 'Home Team Goal Kicks Over/Under', specifier: 'total=6.5', outcomes: [
      {id: '12', desc: 'Over 6.5', odds: '1.42', isActive: 1}, {id: '13', desc: 'Under 6.5', odds: '2.60', isActive: 1}]},
    {id: '900624', desc: 'Away Team Goal Kicks Over/Under', specifier: 'total=8.5', outcomes: [
      {id: '12', desc: 'Over 8.5', odds: '1.59', isActive: 1}, {id: '13', desc: 'Under 8.5', odds: '2.16', isActive: 1}]},
    {id: '900629', desc: 'Goal Kicks 1X2', outcomes: [{id: '1', desc: 'Home', odds: '2.60', isActive: 1}]},
  ],
};

test('SportyBet goal kick markets map to match and team quotes with their lines', () => {
  for (const id of ['900622', '900623', '900624']) assert.ok(EXTRA_MARKET_IDS.includes(id), id);
  const quotes = normalizeSportyBetMarketQuotes(sportyEvent);
  const key = q => `${q.market}|${q.entityType}|${q.entityKey}|${q.line}|${q.selection}`;
  assert.deepEqual(quotes.map(key).sort(), [
    'away_goal_kicks_total|team|away|8.5|Over 8.5', 'away_goal_kicks_total|team|away|8.5|Under 8.5',
    'goal_kicks_total|match||17.5|Over 17.5', 'goal_kicks_total|match||17.5|Under 17.5',
    'home_goal_kicks_total|team|home|6.5|Over 6.5', 'home_goal_kicks_total|team|home|6.5|Under 6.5',
  ]);
  // The 1X2 "most goal kicks" market is not modelled, so it is not captured.
  assert.ok(!quotes.some(q => q.sourceMarketId === '900629'));
  for (const quote of quotes) assert.ok(familyFor(quote), quote.market);
});

// A 6-team double round robin played twice, so every team has 20 matches and the competition has 60.
const TEAMS = ['Alpha FC', 'Bravo FC', 'Charlie FC', 'Delta FC', 'Echo FC', 'Foxtrot FC'];
const OWN = {'Alpha FC': 4, 'Bravo FC': 2, 'Charlie FC': 0, 'Delta FC': 0, 'Echo FC': -1, 'Foxtrot FC': -2};
const FORCES = {'Alpha FC': 3, 'Bravo FC': 0, 'Charlie FC': 0, 'Delta FC': 0, 'Echo FC': 0, 'Foxtrot FC': -2};

function leagueFixtures() {
  const fixtures = [];
  for (let cycle = 0; cycle < 2; cycle += 1) {
    for (const home of TEAMS) for (const away of TEAMS) {
      if (home === away) continue;
      const n = fixtures.length;
      const day = String(1 + (n % 28)).padStart(2, '0');
      const month = String(9 + Math.floor(n / 28)).padStart(2, '0');
      // Goal kicks: own tendency plus how much the opponent forces, with a little deterministic noise.
      const homeKicks = 10 + OWN[home] + FORCES[away] + (n % 3) - 1;
      const awayKicks = 8 + OWN[away] + FORCES[home] + ((n + 1) % 3) - 1;
      fixtures.push({home, away, date: `2026-${month}-${day}`, homeKicks, awayKicks});
    }
  }
  return fixtures;
}

function buildLeague({withColumns = true, capturedAt = '2026-12-10T00:00:00.000Z', count = null} = {}) {
  const db = openDb(':memory:');
  if (!withColumns) beforeGoalKickMigration(db);
  const fixtures = leagueFixtures().slice(0, count ?? undefined);
  importSourceSeason(db, {
    source: 'flashscore', competition: 'Premier League', seasonLabel: '2026/27',
    matches: fixtures.map((f, i) => ({
      sourceMatchId: `m${i}`, date: f.date, kickoffTime: `${f.date}T15:00:00.000Z`, status: 'finished',
      home: {sourceTeamId: f.home, name: f.home, score: 1}, away: {sourceTeamId: f.away, name: f.away, score: 0}, lines: [],
    })),
  }, {now: NOW});
  const ids = Object.fromEntries(db.prepare('SELECT name, id FROM football_teams').all().map(t => [t.name, t.id]));
  const rows = db.prepare(`SELECT m.id, ht.name AS home, at.name AS away, m.match_date AS date FROM football_matches m
    JOIN football_teams ht ON ht.id = m.home_team_id JOIN football_teams at ON at.id = m.away_team_id ORDER BY m.match_date, m.id`).all();
  const byKey = new Map(fixtures.map(f => [`${f.home}|${f.away}|${f.date}`, f]));
  for (const row of rows) {
    const f = byKey.get(`${row.home}|${row.away}|${row.date}`);
    writeMatchTeamStats(db, {matchId: row.id, homeTeamId: ids[row.home], awayTeamId: ids[row.away], source: 'flashscore', capturedAt,
      teamStats: {home: {corners: 5, goalKicks: f.homeKicks}, away: {corners: 4, goalKicks: f.awayKicks}}});
  }
  return {db, ids, fixtures};
}

const matchOf = (ids, home, away) => ({competition: 'Premier League', homeTeamId: ids[home], awayTeamId: ids[away]});
const CUTOFF = '2026-12-15T00:00:00.000Z';

test('the forecast is unavailable without the migration, and says why', () => {
  const {db, ids} = buildLeague({withColumns: false});
  const result = forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: CUTOFF});
  assert.deepEqual({available: result.available, reason: result.reason}, {available: false, reason: 'no-goal-kick-columns'});
  db.close();
});

test('the forecast is unavailable below the competition sample, and when a team has too few matches', () => {
  const small = buildLeague({count: MIN_COMPETITION_MATCHES - 1});
  const result = forecastGoalKicks(small.db, matchOf(small.ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: CUTOFF});
  assert.equal(result.reason, 'competition-sample');
  assert.equal(result.matches, MIN_COMPETITION_MATCHES - 1);
  small.db.close();

  const {db, ids} = buildLeague();
  db.prepare(`INSERT INTO football_teams (id, name, country) VALUES ('ft-new', 'Newcomer FC', 'England')`).run();
  const noHistory = forecastGoalKicks(db, {competition: 'Premier League', homeTeamId: ids['Alpha FC'], awayTeamId: 'ft-new'}, {cutoffAt: CUTOFF});
  assert.equal(noHistory.reason, 'team-sample');
  db.close();
});

test('the forecast scales with how many goal kicks a team takes and how many its opponent forces', () => {
  const {db, ids} = buildLeague();
  const strongForcer = forecastGoalKicks(db, matchOf(ids, 'Charlie FC', 'Alpha FC'), {cutoffAt: CUTOFF});
  const weakForcer = forecastGoalKicks(db, matchOf(ids, 'Charlie FC', 'Foxtrot FC'), {cutoffAt: CUTOFF});
  assert.equal(strongForcer.available, true);
  // Alpha forces many goal kicks, Foxtrot few, so Charlie is expected to take more against Alpha.
  assert.ok(strongForcer.home > weakForcer.home + 2, `${strongForcer.home} vs ${weakForcer.home}`);
  // Alpha takes more goal kicks itself than Foxtrot.
  const own = forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Charlie FC'), {cutoffAt: CUTOFF});
  const ownWeak = forecastGoalKicks(db, matchOf(ids, 'Foxtrot FC', 'Charlie FC'), {cutoffAt: CUTOFF});
  assert.ok(own.home > ownWeak.home + 2);
  assert.ok(Math.abs(own.total - (own.home + own.away)) < 1e-9);
  assert.equal(own.sample.matches, 60);
  assert.ok(own.teamDispersion >= 3 && own.totalDispersion >= 3);
  db.close();
});

test('the forecast ignores goal kicks that were not yet captured at the cutoff', () => {
  const {db, ids} = buildLeague({capturedAt: '2026-12-10T00:00:00.000Z'});
  const early = forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: '2026-12-01T00:00:00.000Z'});
  assert.equal(early.reason, 'competition-sample');
  assert.equal(early.matches, 0);
  assert.equal(forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: '2026-12-10T00:00:00.001Z'}).available, true);
  // A value without a capture time is not known to have existed, so it is excluded too.
  db.prepare('UPDATE football_match_team_stats SET goal_kicks_captured_at = NULL').run();
  assert.equal(forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: CUTOFF}).available, false);
  db.close();
});

test('the fixture being forecast is never part of its own goal kick history', () => {
  const {db} = buildLeague();
  // The latest fixture of the season: every other match precedes it, yet its own counts are stored too.
  const last = db.prepare('SELECT id, match_date AS d, home_team_id AS h, away_team_id AS a FROM football_matches ORDER BY match_date DESC, id DESC LIMIT 1').get();
  const base = {competition: 'Premier League', homeTeamId: last.h, awayTeamId: last.a};
  const afterEverything = '2026-12-14T00:00:00.000Z';
  const earlier = db.prepare('SELECT COUNT(*) AS n FROM football_matches WHERE match_date < ?').get(last.d).n;

  const unguarded = forecastGoalKicks(db, base, {cutoffAt: afterEverything});
  assert.equal(unguarded.sample.matches, 60, 'without a target every stored match is history');
  const asTarget = forecastGoalKicks(db, {...base, id: last.id, kickoffTime: `${last.d}T15:00:00.000Z`}, {cutoffAt: afterEverything});
  // History stops at the target's own kickoff, which removes the target and anything on or after it.
  assert.equal(asTarget.sample.matches, earlier);
  assert.ok(asTarget.sample.matches < 60);
  db.close();
});

test('goal kick forecasts and probabilities are unavailable for competitions whose time rules are unverified', () => {
  const {db, ids} = buildLeague();
  db.prepare("UPDATE football_competitions SET kind = 'cup'").run();
  const result = forecastGoalKicks(db, matchOf(ids, 'Alpha FC', 'Bravo FC'), {cutoffAt: CUTOFF});
  assert.deepEqual({available: result.available, reason: result.reason, kind: result.kind}, {available: false, reason: 'competition-kind-unverified', kind: 'cup'});
  const forecast = {goalKicks: result};
  assert.equal(modelProbabilityForQuote({forecast, family: 'goal_kicks_total', selection: 'over', line: 17.5}), null);
  db.close();
});

test('goal kick probabilities come from the forecast and are unavailable without one', () => {
  const available = {available: true, home: 11, away: 8, total: 19, teamDispersion: 40, totalDispersion: 40};
  const forecast = goalKicks => ({goalKicks});
  const prob = (family, selection, line, f = forecast(available)) => modelProbabilityForQuote({forecast: f, family, selection, line});
  const over = prob('goal_kicks_total', 'over', 17.5);
  const under = prob('goal_kicks_total', 'under', 17.5);
  assert.ok(Math.abs(over.probability + under.probability - 1) < 1e-6);
  assert.ok(over.probability > 0.5, 'expected 19 total should favour over 17.5');
  assert.ok(prob('home_goal_kicks_total', 'over', 9.5).probability < prob('home_goal_kicks_total', 'over', 5.5).probability);
  assert.ok(prob('away_goal_kicks_total', 'under', 12.5).probability > 0.8);
  // An integer line can push.
  assert.ok(prob('goal_kicks_total', 'over', 19).pushProbability > 0);
  assert.equal(prob('goal_kicks_total', 'over', 17.5, forecast({available: false, reason: 'competition-sample'})), null);
  assert.equal(prob('goal_kicks_total', 'over', 17.5, {}), null);
});

function settlementDb({kind = 'league', goalKicks = [14, 7], withColumns = true, label = '2026/27'} = {}) {
  const db = openDb(':memory:');
  if (!withColumns) beforeGoalKickMigration(db);
  const competition = kind === 'league' ? 'Premier League' : 'UEFA Champions League';
  importSourceSeason(db, {source: 'flashscore', competition, seasonLabel: label, matches: [{
    sourceMatchId: 'g1', date: '2026-12-05', kickoffTime: '2026-12-05T15:00:00.000Z', status: 'finished',
    home: {sourceTeamId: 'h', name: 'Home FC', score: 2}, away: {sourceTeamId: 'a', name: 'Away FC', score: 1}, lines: []}]}, {now: NOW});
  const match = db.prepare('SELECT id, home_team_id AS h, away_team_id AS a FROM football_matches').get();
  if (goalKicks) {
    writeMatchTeamStats(db, {matchId: match.id, homeTeamId: match.h, awayTeamId: match.a, source: 'flashscore',
      teamStats: {home: {corners: 5, goalKicks: goalKicks[0]}, away: {corners: 4, goalKicks: goalKicks[1]}}});
  }
  const quote = (market, line, selection, odds, entityType = 'match', entityKey = '') => ({
    market, line, selection, odds, entityType, entityKey, quoteKey: `${market}|${line}|${selection}`});
  importFootballMarketQuotes(db, {matchId: match.id, capturedAt: '2026-12-05T10:00:00.000Z', quotes: [
    quote('goal_kicks_total', 20.5, 'Over 20.5', 1.9), quote('goal_kicks_total', 20.5, 'Under 20.5', 1.9),
    quote('goal_kicks_total', 21, 'Over 21', 1.9),
    quote('home_goal_kicks_total', 13.5, 'Over 13.5', 1.9, 'team', 'home'), quote('away_goal_kicks_total', 7.5, 'Under 7.5', 1.9, 'team', 'away'),
  ]});
  return db;
}

test('goal kick markets settle against the stored team counts, with pushes on an integer line', () => {
  const db = settlementDb({goalKicks: [14, 7]});
  const result = evaluateFootballMarketQuotes(db, {competition: competitionName(db), season: '2026/27'});
  // Total is 21: Over 20.5 wins, Under 20.5 loses, Over 21 pushes; home 14 beats 13.5; away 7 is under 7.5.
  assert.deepEqual({q: result.families.goal_kicks_total.quoted, w: result.families.goal_kicks_total.wins,
    l: result.families.goal_kicks_total.losses, p: result.families.goal_kicks_total.pushes}, {q: 3, w: 1, l: 1, p: 1});
  assert.equal(result.families.home_goal_kicks_total.wins, 1);
  assert.equal(result.families.away_goal_kicks_total.wins, 1);
  db.close();
});

function competitionName(db) {
  return db.prepare('SELECT c.name FROM football_competitions c').get().name;
}

test('goal kick markets are skipped, not settled, when counts are missing or the column does not exist', () => {
  const missing = settlementDb({goalKicks: null});
  const a = evaluateFootballMarketQuotes(missing, {competition: competitionName(missing), season: '2026/27'});
  assert.equal(a.families.goal_kicks_total.settled, 0);
  assert.equal(a.families.goal_kicks_total.skipped, 3);
  missing.close();

  const noColumn = settlementDb({goalKicks: null, withColumns: false});
  const b = evaluateFootballMarketQuotes(noColumn, {competition: competitionName(noColumn), season: '2026/27'});
  assert.equal(b.families.goal_kicks_total.settled, 0);
  noColumn.close();
});

test('goal kick markets are not settled for non-league competitions until regular time is verified', () => {
  const db = settlementDb({kind: 'cup'});
  const result = evaluateFootballMarketQuotes(db, {competition: competitionName(db), season: '2026/27'});
  assert.equal(result.families.goal_kicks_total.settled, 0);
  assert.equal(result.families.goal_kicks_total.skipped, 3);
  db.close();
});
