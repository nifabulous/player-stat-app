'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLowOddsFootballSlip,
  estimateTeamMarketProbability,
} = require('../server/football-low-odds-slip');

function makeLeg(idx, overrides = {}) {
  return {
    matchId: `m-${idx}`,
    fixture: `Team A${idx} vs Team B${idx}`,
    kickoffTime: '2026-12-23T20:00:00.000Z',
    bookmaker: 'sportybet',
    market: 'total_goals',
    entityType: 'match',
    line: 0.5,
    selection: 'Over 0.5',
    odds: 1.25,
    modelProbability: 0.88,
    capturedAt: '2026-12-22T20:00:00.000Z',
    importedAt: '2026-12-22T20:01:00.000Z',
    forecastId: `fp-${idx}`,
    forecastCutoffAt: '2026-12-22T20:02:00.000Z',
    forecastGeneratedAt: '2026-12-22T20:05:00.000Z',
    ...overrides,
  };
}

test('builds flexible 10x-20x team-only slip and rejects player props, bad odds, negative edge, and post-cutoff quotes', () => {
  const candidates = [];
  for (let i = 1; i <= 14; i += 1) candidates.push(makeLeg(i, {odds: 1.25, modelProbability: 0.88}));
  // Disallowed cases:
  candidates.push(makeLeg(99, {market: 'player_shots', entityType: 'player'}));
  candidates.push(makeLeg(98, {odds: 1.05, modelProbability: 0.99})); // below 1.08
  candidates.push(makeLeg(97, {odds: 1.45, modelProbability: 0.80})); // above 1.35
  candidates.push(makeLeg(96, {odds: 1.20, modelProbability: 0.82})); // negative edge (-1.6%)
  candidates.push(makeLeg(95, {capturedAt: '2026-12-22T22:00:00.000Z'})); // after asOf
  candidates.push(makeLeg(94, {bookmaker: 'stake'})); // wrong provider

  const slip = buildLowOddsFootballSlip(candidates, {
    provider: 'sportybet',
    asOf: '2026-12-22T21:00:00.000Z',
    parlayStake: 10,
    singleStake: 5,
  });

  assert.equal(slip.shadowOnly, true);
  assert.equal(slip.provider, 'sportybet');
  assert.equal(slip.reachedMinTarget, true);
  assert.ok(slip.combinedOdds >= 10 && slip.combinedOdds <= 20, `combinedOdds=${slip.combinedOdds}`);
  assert.equal(slip.legCount, 11); // 1.25^11 = 11.64x
  assert.equal(slip.rejectedByReason['non-team-market'], 1);
  assert.equal(slip.rejectedByReason['odds-outside-band'], 2);
  assert.equal(slip.rejectedByReason['edge-below-minimum'], 1);
  assert.equal(slip.rejectedByReason['after-asOf'], 1);
  assert.equal(slip.rejectedByReason['wrong-provider'], 1);
  assert.equal(slip.stakePlan.parlayStake, 10);
  assert.equal(slip.stakePlan.totalSinglesStake, 55);
  assert.equal(slip.stakePlan.totalStaked, 65);
});

test('keeps max 1 leg per match and never adds filler legs when below 10x target', () => {
  const slip = buildLowOddsFootballSlip([
    makeLeg(1, {market: 'total_goals', selection: 'Over 0.5', odds: 1.20, modelProbability: 0.90}),
    makeLeg(1, {market: 'home_goals_total', selection: 'Over 0.5', odds: 1.30, modelProbability: 0.88}),
    makeLeg(2, {market: 'total_goals', line: 5.5, selection: 'Under 5.5', odds: 1.18, modelProbability: 0.91}),
  ], {
    provider: 'sportybet',
    asOf: '2026-12-22T21:00:00.000Z',
  });

  assert.equal(slip.legCount, 2);
  assert.equal(slip.reachedMinTarget, false);
  assert.equal(slip.shortfallReason, 'below-min-target-no-filler-legs');
  assert.equal(slip.legs[0].market, 'home_goals_total'); // highest edge for match 1 kept
});

test('estimates Poisson team-market probabilities from football forecast', () => {
  const forecast = {
    expectedGoals: {home: 1.8, away: 1.1, total: 2.9},
    expectedCorners: {home: 5.5, away: 4.0, total: 9.5},
    expectedCards: {total: 4.2},
    probabilities: {homeWin: 0.55, draw: 0.24, awayWin: 0.21},
  };
  const over05 = estimateTeamMarketProbability(forecast, {market: 'total_goals', line: 0.5, selection: 'Over 0.5'});
  const under55 = estimateTeamMarketProbability(forecast, {market: 'total_goals', line: 5.5, selection: 'Under 5.5'});
  const homeToScore = estimateTeamMarketProbability(forecast, {market: 'home_goals_total', line: 0.5, selection: 'Over 0.5'});
  const dc1x = estimateTeamMarketProbability(forecast, {market: 'double_chance', selection: 'Home or Draw'});
  const cards3p = estimateTeamMarketProbability(forecast, {market: 'cards_total', selection: '3+'});

  assert.ok(over05.probability > 0.90);
  assert.ok(under55.probability > 0.90);
  assert.ok(homeToScore.probability > 0.80);
  assert.equal(Number(dc1x.probability.toFixed(2)), 0.79);
  assert.ok(cards3p.probability > 0.75);
});

test('enforces forecast cutoff, provenance, quarter-line and handicap_3way line rejection, push-aware fair odds, and non-negative stakes', () => {
  const slip = buildLowOddsFootballSlip([
    makeLeg(1, {line: 4, selection: 'Under 4', odds: 1.30, modelProbability: 0.65, pushProbability: 0.25}),
    makeLeg(7, {line: 4, selection: 'Under 4', odds: 1.30, probabilityKind: 'conditional', modelProbability: 0.8667, pushProbability: 0.25}),
    makeLeg(8, {forecastCutoffAt: null, forecast: {expectedGoals: {home: 1.8, away: 1.1, total: 2.9}}}), // in-memory forecast without cutoff rejected
    makeLeg(2, {forecastGeneratedAt: '2026-12-22T22:00:00.000Z'}), // forecast after asOf
    makeLeg(3, {line: null}), // missing required line
    makeLeg(4, {line: 2.25, selection: 'Over 2.25'}), // unsupported Asian quarter line
    makeLeg(5, {market: 'handicap_3way', line: null, selection: 'Home (0:1)'}), // missing 3-way line
    makeLeg(6, {forecastId: null}), // missing provenance
    makeLeg(9, {market: 'btts', line: null, selection: 'Yes', odds: 1.30, modelProbability: 0.70, pushProbability: 0.20}), // impossible push on btts
    makeLeg(12, {market: 'btts', line: 1, selection: 'Yes', odds: 1.30, modelProbability: 0.70, pushProbability: 0.20}), // btts with bogus integer line
    makeLeg(10, {line: 1.5, selection: 'Over 1.5', odds: 1.30, modelProbability: 0.70, pushProbability: 0.20}), // impossible push on half-point line
    makeLeg(11, {kickoffTime: '2026-12-22T20:30:00.000Z'}), // already kicked off relative to asOf 21:00
    makeLeg(13, {market: 'total_goals', line: 0.5, selection: 'Home Win'}), // invalid selection for total_goals
    makeLeg(14, {importedAt: null}), // missing import timestamp rejected
    makeLeg(15, {importedAt: '2026-12-22T21:30:00.000Z'}), // delayed import after asOf rejected
  ], {
    provider: 'sportybet',
    asOf: '2026-12-22T21:00:00.000Z',
  });

  assert.equal(slip.legCount, 2);
  // (1 - 0.25) / 0.65 = 1.1538 -> 1.154 for both unconditional and conditional inputs
  assert.equal(slip.legs[0].fairOdds, 1.154);
  assert.equal(slip.legs[1].fairOdds, 1.154);
  assert.equal(slip.fairParlayOdds, null);
  assert.equal(slip.estimatedAllLegsWinProb, 0.4225);
  assert.equal(slip.estimatedProfitableTicketProb, 0.7475);
  assert.equal(slip.rejectedByReason['invalid-forecast-cutoff'], 1);
  assert.equal(slip.rejectedByReason['forecast-after-asOf'], 1);
  assert.equal(slip.rejectedByReason['missing-line'], 2);
  assert.equal(slip.rejectedByReason['unsupported-quarter-line'], 1);
  assert.equal(slip.rejectedByReason['missing-forecast-provenance'], 1);
  assert.equal(slip.rejectedByReason['invalid-push-probability'], 3);
  assert.equal(slip.rejectedByReason['kickoff-passed'], 1);
  assert.equal(slip.rejectedByReason['invalid-market-selection'], 1);
  assert.equal(slip.rejectedByReason['invalid-timestamp'], 1);
  assert.equal(slip.rejectedByReason['after-asOf'], 1);

  assert.throws(() => buildLowOddsFootballSlip([], {
    asOf: '2026-12-22T21:00:00.000Z',
    parlayStake: -5,
    singleStake: 1,
  }), /non-negative/);

  assert.throws(() => buildLowOddsFootballSlip([], {
    asOf: '2026-12-22T21:00:00.000Z',
    minEdge: 0,
  }), /strictly positive/);

  assert.equal(estimateTeamMarketProbability(
    {expectedGoals: {home: 1.8, away: 1.1, total: 2.9}},
    {market: 'total_goals', line: 100000, selection: 'Over 100000'},
  ), null);
  assert.equal(estimateTeamMarketProbability(
    {expectedCards: {total: 4.2}},
    {market: 'cards_total', selection: '999999999+'},
  ), null);
  assert.equal(estimateTeamMarketProbability(
    {expectedGoals: {home: 1.8, away: 1.1, total: 2.9}},
    {market: 'total_goals', line: 0.5, selection: 'Over 3.5'},
  ), null);
});

test('allows N+ cards_total selection without separate line field (Issue #235)', () => {
  const slip = buildLowOddsFootballSlip([
    makeLeg(20, {market: 'cards_total', line: null, selection: '3+', odds: 1.25, modelProbability: 0.85, pushProbability: 0}),
  ], {
    provider: 'sportybet',
    asOf: '2026-12-22T21:00:00.000Z',
  });
  assert.equal(slip.legCount, 1);
  assert.equal(slip.legs[0].selection, '3+');
  assert.equal(slip.legs[0].line, null);
});

test('daily slip route rejects non-ISO asOf and invalid minEdge', () => {
  const {handleFootballRequest} = require('../server/football-route');
  let status = null;
  let body = null;
  handleFootballRequest({
    db: {},
    url: new URL('http://localhost:3000/api/football/daily-slip?asOf=not-a-date'),
    memoByDbVersion: (_db, _key, fn) => fn(),
    send: (s, b) => { status = s; body = b; return true; },
  });
  assert.equal(status, 400);
  assert.match(body.error, /ISO/);

  handleFootballRequest({
    db: {},
    url: new URL('http://localhost:3000/api/football/daily-slip?minEdge=0'),
    memoByDbVersion: (_db, _key, fn) => fn(),
    send: (s, b) => { status = s; body = b; return true; },
  });
  assert.equal(status, 400);
  assert.match(body.error, /strictly positive/);
});

test('buildDailyFootballSlipFromDb enforces cutoff, ignores post-cutoff rows, and keeps newest quote before odds filter', () => {
  const {DatabaseSync} = require('node:sqlite');
  const {buildDailyFootballSlipFromDb} = require('../server/football-daily-slip-loader');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE football_teams (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE football_matches (id TEXT PRIMARY KEY, match_date TEXT, kickoff_time TEXT, home_team_id TEXT, away_team_id TEXT, status TEXT);
    CREATE TABLE football_market_quotes (match_id TEXT, bookmaker TEXT, market TEXT, line REAL, selection TEXT, odds REAL, entity_type TEXT, captured_at TEXT, imported_at TEXT);
    CREATE TABLE football_predictions (id TEXT PRIMARY KEY, match_id TEXT, generated_at TEXT, cutoff_at TEXT, forecast_json TEXT);

    INSERT INTO football_teams VALUES ('ht1', 'Arsenal'), ('at1', 'Chelsea');
    INSERT INTO football_matches VALUES ('m1', '2026-12-23', '2026-12-23T19:00:00.000Z', 'ht1', 'at1', 'scheduled');

    -- Valid pre-cutoff quote (Over 0.5 at 1.25) and a post-cutoff quote that must be ignored.
    INSERT INTO football_market_quotes VALUES ('m1', 'sportybet', 'total_goals', 0.5, 'Over 0.5', 1.25, 'match', '2026-12-22T20:00:00.000Z', '2026-12-22T20:01:00.000Z');
    INSERT INTO football_market_quotes VALUES ('m1', 'sportybet', 'total_goals', 0.5, 'Over 0.5', 1.33, 'match', '2026-12-22T22:00:00.000Z', '2026-12-22T22:01:00.000Z');

    -- Older in-range Under 5.5 replaced by newer out-of-range 1.03 quote before cutoff -> must NOT fall back to 1.20.
    INSERT INTO football_market_quotes VALUES ('m1', 'sportybet', 'total_goals', 5.5, 'Under 5.5', 1.20, 'match', '2026-12-22T19:00:00.000Z', '2026-12-22T19:01:00.000Z');
    INSERT INTO football_market_quotes VALUES ('m1', 'sportybet', 'total_goals', 5.5, 'Under 5.5', 1.03, 'match', '2026-12-22T20:30:00.000Z', '2026-12-22T20:31:00.000Z');

    -- Valid pre-cutoff forecast and a post-cutoff forecast that must be ignored.
    INSERT INTO football_predictions VALUES ('fp-ok', 'm1', '2026-12-22T20:05:00.000Z', '2026-12-22T20:02:00.000Z', '{"expectedGoals":{"home":1.8,"away":1.2,"total":3.0}}');
    INSERT INTO football_predictions VALUES ('fp-late', 'm1', '2026-12-22T22:05:00.000Z', '2026-12-22T22:02:00.000Z', '{"expectedGoals":{"home":0.1,"away":0.1,"total":0.2}}');
  `);

  const slip = buildDailyFootballSlipFromDb(db, {
    bookmaker: 'sportybet',
    asOf: '2026-12-22T21:00:00.000Z',
    horizonHours: 48,
  });
  db.close();

  assert.equal(slip.legCount, 1);
  assert.equal(slip.legs[0].selection, 'Over 0.5');
  assert.equal(slip.legs[0].odds, 1.25);
  assert.equal(slip.rejectedByReason['odds-outside-band'], 1);
});
