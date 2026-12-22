'use strict';

// Read-only aggregation for the Performance page. It reuses the paper report, so every number comes from a
// selection that was frozen before tip-off, priced with what was saved by the forecast cutoff.

const nba = require('./prediction-core');
const {normalizeTwoWayOdds} = require('./market-math');
const {paperReport} = require('./nba-paper-report');
const {assessEvidence, basketballEvidence, clusteredMean} = require('./pick-evidence');

const LAGOS_OFFSET = 3600000; // Africa/Lagos is UTC+1 all year.
const PRICES = ['not-standalone', 'sgm', 'unspecified', 'standalone'];
const SELECTION_LIMIT = 100;
const DECIDED = new Set(['win', 'loss']);
const GRADED = new Set(['win', 'loss', 'push']);

const lagosDay = iso => new Date(Date.parse(iso) + LAGOS_OFFSET).toISOString().slice(0, 10);
const round = value => (Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null);
const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const bandOf = probability => Math.min(9, Math.floor(probability * 10 + 1e-9));
const returnOf = entry => (entry.result === 'win' ? entry.odds - 1 : entry.result === 'loss' ? -1 : 0);

// How the price moved for the picked side between the entry capture and the last later capture before tip-off.
// A price imported after tip-off is ignored, because a backdated capture time could rewrite the result.
function movement(entry, rows) {
  const taken = Date.parse(entry.capturedAt);
  const tip = Date.parse(entry.scheduledAt);
  const later = (rows || []).filter(row => Date.parse(row.capturedAt) > taken && Date.parse(row.capturedAt) < tip
    && Date.parse(row.importedAt) < tip);
  if (!later.length) return null;
  const last = Math.max(...later.map(row => Date.parse(row.capturedAt)));
  const closing = later.filter(row => Date.parse(row.capturedAt) === last)
    .map(row => ({line: row.line, fair: normalizeTwoWayOdds(row.overOdds, row.underOdds)}))
    .filter(row => row.fair);
  if (!closing.length) return null;
  const same = closing.find(row => row.line === entry.line);
  let change;
  if (same) {
    if (entry.marketProbability === null) return null;
    change = same.fair[entry.side + 'Probability'] - entry.marketProbability;
  } else {
    // The line was replaced. The main line is the one priced closest to even.
    const main = closing.sort((a, b) => Math.abs(a.fair.overProbability - 0.5) - Math.abs(b.fair.overProbability - 0.5))[0];
    change = entry.side === 'over' ? main.line - entry.line : entry.line - main.line;
  }
  return change > 1e-9 ? 'toward' : change < -1e-9 ? 'away' : 'unchanged';
}

// Runs one query for just the ids the selections name.
function rowsFor(db, ids, sql) {
  const wanted = [...new Set(ids.filter(Boolean))];
  return wanted.length ? db.prepare(sql(wanted.map(() => '?').join(','))).all(...wanted) : [];
}

function capturedRows(db, entries) {
  const rows = rowsFor(db, entries.map(entry => entry.gameId), marks => `SELECT game_id AS gameId, player_id AS playerId,
      market, provider, captured_at AS capturedAt, imported_at AS importedAt, line, over_odds AS overOdds,
      under_odds AS underOdds
    FROM market_lines WHERE game_id IN (${marks})
      AND player_id IS NOT NULL AND over_odds IS NOT NULL AND under_odds IS NOT NULL AND line IS NOT NULL`);
  return Map.groupBy(rows, row => JSON.stringify([row.gameId, row.playerId, row.market, row.provider]));
}

function loadPerformance(db, season) {
  const {entries} = paperReport(db, season);
  const versions = new Map(db.prepare(`SELECT p.id, r.model_version AS version FROM player_predictions p
    JOIN prediction_runs r ON r.id = p.run_id WHERE r.sport = 'basketball' AND r.season = ?`).all(season)
    .map(row => [row.id, String(row.version)]));
  const players = new Map(rowsFor(db, entries.map(entry => entry.playerId), marks => `SELECT id,
    COALESCE(preferred_name, display_name) AS name FROM canonical_players WHERE id IN (${marks})`)
    .map(row => [row.id, row.name]));
  const games = new Map(rowsFor(db, entries.map(entry => entry.gameId), marks => `SELECT g.id, a.name AS away, h.name AS home
    FROM games g JOIN canonical_teams h ON h.id = g.home_team_id JOIN canonical_teams a ON a.id = g.away_team_id
    WHERE g.id IN (${marks})`).map(row => [row.id, `${row.away} at ${row.home}`]));
  const captures = capturedRows(db, entries);
  const evidence = assessEvidence(basketballEvidence(db, season)).filter(row => row.cohort === 'recommended')
    .map(row => ({market: row.market.replace('basketball:', ''), price: row.product, status: row.status,
      settled: row.settled, days: row.dates}));
  return {
    evidence,
    evidenceVersion: String(nba.MODEL_VERSION),
    entries: entries.map(entry => ({
      ...entry,
      day: lagosDay(entry.scheduledAt),
      modelVersion: versions.get(entry.predictionId) ?? null,
      player: players.get(entry.playerId) ?? null,
      game: games.get(entry.gameId) ?? null,
      closing: movement(entry, captures.get(JSON.stringify([entry.gameId, entry.playerId, entry.market, entry.provider]))),
    })),
  };
}

function summarize(entries) {
  const count = result => entries.filter(entry => entry.result === result).length;
  const graded = entries.filter(entry => GRADED.has(entry.result));
  const wins = count('win');
  const losses = count('loss');
  const profit = graded.reduce((sum, entry) => sum + returnOf(entry), 0);
  // Picks from one game move together, so the error of the return is clustered by game.
  const spread = clusteredMean(graded.map(entry => ({cluster: entry.gameId, value: returnOf(entry)})), 1);
  return {
    selections: entries.length, units: graded.length, wins, losses, pushes: count('push'),
    voids: count('void'), pending: count('pending'), missing: count('missing'),
    profit: round(profit),
    roi: graded.length ? round(profit / graded.length) : null,
    roiError: spread.lower === null ? null : round(spread.mean - spread.lower),
    hitRate: wins + losses ? round(wins / (wins + losses)) : null,
  };
}

const brief = entries => {
  const {units, wins, losses, profit, roi, roiError} = summarize(entries);
  return {units, wins, losses, profit, roi, roiError};
};

// Daily totals with the running profit and its fall from the best point so far.
function daily(entries) {
  let cumulative = 0;
  let peak = 0;
  return [...Map.groupBy(entries, entry => entry.day)].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => {
    const {selections, units, profit} = summarize(list);
    cumulative += profit;
    peak = Math.max(peak, cumulative);
    return {day, selections, units, profit, cumulative: round(cumulative), drawdown: round(peak - cumulative)};
  });
}

// Model and bookmaker are compared on exactly the same settled selections, so both need a margin free price.
const comparable = entries => entries.filter(entry => DECIDED.has(entry.result) && entry.marketProbability !== null);

function probabilityBands(entries) {
  return [...Map.groupBy(comparable(entries), entry => bandOf(entry.modelProbability))].sort(([a], [b]) => a - b)
    .map(([band, list]) => {
      const {wins, profit, roi} = summarize(list);
      return {low: band / 10, high: (band + 1) / 10, count: list.length,
        predicted: round(mean(list.map(entry => entry.modelProbability))), observed: round(wins / list.length),
        bookmaker: round(mean(list.map(entry => entry.marketProbability))), profit, roi};
    });
}

function scores(entries) {
  const priced = comparable(entries);
  const score = key => ({
    brier: round(mean(priced.map(entry => (entry[key] - Number(entry.result === 'win')) ** 2))),
    logLoss: round(mean(priced.map(entry => {
      const p = Math.min(0.999, Math.max(0.001, entry[key]));
      return -Math.log(entry.result === 'win' ? p : 1 - p);
    }))),
  });
  return {count: priced.length, model: score('modelProbability'), bookmaker: score('marketProbability')};
}

function markets(entries) {
  return [...Map.groupBy(entries, entry => entry.market)].sort(([a], [b]) => a.localeCompare(b)).map(([market, list]) => ({
    market, all: brief(list),
    over: brief(list.filter(entry => entry.side === 'over')),
    under: brief(list.filter(entry => entry.side === 'under')),
  }));
}

function projection(entries) {
  const measured = entries.filter(entry => GRADED.has(entry.result)
    && Number.isFinite(entry.expected) && Number.isFinite(entry.actual));
  return [...Map.groupBy(measured, entry => entry.market)].sort(([a], [b]) => a.localeCompare(b)).map(([market, list]) => ({
    market, count: list.length,
    bias: round(mean(list.map(entry => entry.actual - entry.expected))),
    meanError: round(mean(list.map(entry => Math.abs(entry.actual - entry.expected)))),
  }));
}

function closingSummary(entries) {
  const count = value => entries.filter(entry => entry.closing === value).length;
  const [toward, away, unchanged] = [count('toward'), count('away'), count('unchanged')];
  return {selections: entries.length, laterPrice: toward + away + unchanged, toward, away, unchanged};
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FILTERS = {
  from: value => DAY_PATTERN.test(value),
  to: value => DAY_PATTERN.test(value),
  day: value => DAY_PATTERN.test(value),
  market: value => /^[A-Za-z0-9]{1,40}$/.test(value),
  side: value => value === 'over' || value === 'under',
  provider: value => /^[A-Za-z0-9-]{1,40}$/.test(value),
  model: value => /^\d{1,4}$/.test(value),
  price: value => PRICES.includes(value),
  band: value => /^0(\.[0-9])?$/.test(value),
};

function readFilters(params) {
  const filters = {price: 'not-standalone'};
  for (const [name, valid] of Object.entries(FILTERS)) {
    const value = params.get(name);
    if (value === null || value === '') continue;
    if (!valid(value)) return {error: `${name} is invalid`};
    filters[name] = value;
  }
  return {filters};
}

const priceMatches = (product, price) => (price === 'not-standalone' ? product !== 'standalone' : product === price);
const unique = values => [...new Set(values.filter(value => value !== null))].sort();

function buildReport({entries, evidence, evidenceVersion}, filters, season) {
  const price = filters.price || 'not-standalone';
  const kept = entries.filter(entry => priceMatches(entry.product, price)
    && (!filters.from || entry.day >= filters.from) && (!filters.to || entry.day <= filters.to)
    && (!filters.market || entry.market === filters.market) && (!filters.side || entry.side === filters.side)
    && (!filters.provider || entry.provider === filters.provider) && (!filters.model || entry.modelVersion === filters.model));
  const byDay = daily(kept);
  // The drill-down keys narrow only the list of selections, never the totals above it.
  const band = filters.band === undefined ? null : bandOf(Number(filters.band));
  const picked = kept.filter(entry => (!filters.day || entry.day === filters.day)
      && (band === null || (DECIDED.has(entry.result) && entry.marketProbability !== null
        && bandOf(entry.modelProbability) === band)))
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt) || String(a.player).localeCompare(String(b.player))
      || a.market.localeCompare(b.market));
  return {
    season,
    coverage: {selections: kept.length, games: new Set(kept.map(entry => entry.gameId)).size, days: byDay.length,
      firstDay: byDay[0]?.day ?? null, lastDay: byDay.at(-1)?.day ?? null},
    options: {
      days: unique(entries.map(entry => entry.day)),
      markets: unique(entries.map(entry => entry.market)),
      providers: unique(entries.map(entry => entry.provider ?? null)),
      models: unique(entries.map(entry => entry.modelVersion)).sort((a, b) => Number(b) - Number(a)),
      prices: PRICES.map(id => ({id, count: entries.filter(entry => priceMatches(entry.product, id)).length})),
    },
    applied: {...filters, price},
    summary: {...summarize(kept), maxDrawdown: round(Math.max(0, ...byDay.map(row => row.drawdown)))},
    byDay,
    bands: probabilityBands(kept),
    scores: scores(kept),
    markets: markets(kept),
    projection: projection(kept),
    closing: closingSummary(kept),
    evidence: {modelVersion: evidenceVersion, rows: evidence},
    selections: {
      total: picked.length,
      rows: picked.slice(0, SELECTION_LIMIT).map(entry => ({
        playerId: entry.playerId, player: entry.player, game: entry.game, scheduledAt: entry.scheduledAt, day: entry.day,
        market: entry.market, side: entry.side, line: entry.line, odds: entry.odds,
        modelProbability: entry.modelProbability, marketProbability: round(entry.marketProbability),
        result: entry.result, expected: entry.expected, actual: entry.actual,
        generatedAt: entry.generatedAt, capturedAt: entry.capturedAt, provider: entry.provider,
        product: entry.product, modelVersion: entry.modelVersion,
      })),
    },
  };
}

module.exports = {loadPerformance, buildReport, readFilters, movement};
