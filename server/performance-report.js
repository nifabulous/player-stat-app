'use strict';

// Read-only aggregation for the Performance page. It reuses the paper report, so every number comes from a
// selection that was frozen before tip-off, priced with what was saved by the forecast cutoff.

const nba = require('./prediction-core');
const {normalizeTwoWayOdds} = require('./market-math');
const {paperReport} = require('./nba-paper-report');
const {assessEvidence, basketballEvidence, clusteredMean} = require('./pick-evidence');
const {classifyProduct} = require('./agents/three-pm-eval');

const LAGOS_OFFSET = 3600000; // Africa/Lagos is UTC+1 all year.
const PRICES = ['not-standalone', 'sgm', 'unspecified', 'standalone'];
const SELECTION_LIMIT = 100;
const ID_BATCH = 200; // Keeps each query well inside the parameter limit.
const DECIDED = new Set(['win', 'loss']);
const GRADED = new Set(['win', 'loss', 'push']);

const lagosDay = iso => new Date(Date.parse(iso) + LAGOS_OFFSET).toISOString().slice(0, 10);
const round = value => (Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null);
const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const bandOf = probability => Math.min(9, Math.floor(probability * 10 + 1e-9));
const returnOf = entry => (entry.result === 'win' ? entry.odds - 1 : entry.result === 'loss' ? -1 : 0);

// How the price moved for the picked side between the entry capture and the last later capture before tip-off.
// A price imported after tip-off is ignored, because a backdated capture time could rewrite the result. Only a
// price of the same known type is compared, so an unlabelled selection has no movement.
function movement(entry, rows) {
  if (entry.product === 'unspecified') return null;
  const taken = Date.parse(entry.capturedAt);
  const tip = Date.parse(entry.scheduledAt);
  const later = (rows || []).filter(row => row.product === entry.product && Date.parse(row.capturedAt) > taken
    && Date.parse(row.capturedAt) < tip && Date.parse(row.importedAt) < tip);
  if (!later.length) return null;
  const last = Math.max(...later.map(row => Date.parse(row.capturedAt)));
  const closing = later.filter(row => Date.parse(row.capturedAt) === last)
    .map(row => ({line: row.line, fair: normalizeTwoWayOdds(row.overOdds, row.underOdds)}))
    .filter(row => row.fair);
  if (!closing.length) return null;
  const same = closing.find(row => row.line === entry.line);
  let change;
  if (same) {
    if (!Number.isFinite(entry.marketProbability)) return null;
    change = same.fair[entry.side + 'Probability'] - entry.marketProbability;
  } else {
    // The line was replaced. The main line is the one priced closest to even. "toward" means the market moved the way
    // of the pick: a higher line says the player is now expected to do more, which agrees with an over.
    const main = closing.sort((a, b) => Math.abs(a.fair.overProbability - 0.5) - Math.abs(b.fair.overProbability - 0.5))[0];
    change = entry.side === 'over' ? main.line - entry.line : entry.line - main.line;
  }
  return change > 1e-9 ? 'toward' : change < -1e-9 ? 'away' : 'unchanged';
}

function batches(ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  return Array.from({length: Math.ceil(wanted.length / ID_BATCH)}, (_, index) => wanted.slice(index * ID_BATCH, (index + 1) * ID_BATCH));
}

// Runs a query for just the ids the selections name.
const rowsFor = (db, ids, sql) => batches(ids).flatMap(batch => db.prepare(sql(batch.map(() => '?').join(','))).all(...batch));
// Keeps only the newest price captured after each selection and captured and imported before its tip-off, a batch of
// selections at a time, so the rows returned do not grow with the captured history. The newest capture is kept for
// each product label and source link kind, and classifyProduct() then decides which of them match the selection.
function closingMovements(db, entries) {
  const query = db.prepare(`WITH wanted AS (
      SELECT key AS position, json_extract(value, '$[0]') AS gameId, json_extract(value, '$[1]') AS playerId,
        json_extract(value, '$[2]') AS market, json_extract(value, '$[3]') AS provider,
        json_extract(value, '$[4]') AS taken, json_extract(value, '$[5]') AS tip
      FROM json_each(?)),
    later AS (
      SELECT w.position, ml.captured_at AS capturedAt, ml.imported_at AS importedAt, ml.line, ml.over_odds AS overOdds,
        ml.under_odds AS underOdds, ml.source_url AS sourceUrl, json_extract(ml.payload_json, '$.product') AS payloadProduct,
        DENSE_RANK() OVER (PARTITION BY w.position, json_extract(ml.payload_json, '$.product'),
          instr(lower(COALESCE(ml.source_url, '')), '/sgm') > 0 ORDER BY julianday(ml.captured_at) DESC) AS age
      FROM wanted w CROSS JOIN market_lines ml ON ml.game_id = w.gameId AND ml.player_id = w.playerId AND ml.market = w.market
      WHERE ml.provider = w.provider AND julianday(ml.captured_at) > julianday(w.taken)
        AND julianday(ml.captured_at) < julianday(w.tip) AND julianday(ml.imported_at) < julianday(w.tip)
        AND ml.over_odds IS NOT NULL AND ml.under_odds IS NOT NULL AND ml.line IS NOT NULL)
    SELECT * FROM later WHERE age = 1`);
  const typed = entries.filter(entry => entry.product !== 'unspecified');
  const moved = new Map();
  for (let start = 0; start < typed.length; start += ID_BATCH) {
    const batch = typed.slice(start, start + ID_BATCH);
    const wanted = batch.map(entry => [entry.gameId, entry.playerId, entry.market, entry.provider, entry.capturedAt, entry.scheduledAt]);
    const later = Map.groupBy(query.all(JSON.stringify(wanted))
      .map(row => ({...row, product: classifyProduct(row.payloadProduct, row.sourceUrl)})), row => row.position);
    batch.forEach((entry, position) => moved.set(entry, movement(entry, later.get(position))));
  }
  return moved;
}

function loadPerformance(db, season) {
  const {entries} = paperReport(db, season);
  const versions = new Map(rowsFor(db, entries.map(entry => entry.predictionId), marks => `SELECT p.id,
    r.model_version AS version FROM player_predictions p JOIN prediction_runs r ON r.id = p.run_id WHERE p.id IN (${marks})`)
    .map(row => [row.id, String(row.version)]));
  const players = new Map(rowsFor(db, entries.map(entry => entry.playerId), marks => `SELECT id,
    COALESCE(preferred_name, display_name) AS name FROM canonical_players WHERE id IN (${marks})`)
    .map(row => [row.id, row.name]));
  const games = new Map(rowsFor(db, entries.map(entry => entry.gameId), marks => `SELECT g.id, a.name AS away, h.name AS home
    FROM games g JOIN canonical_teams h ON h.id = g.home_team_id JOIN canonical_teams a ON a.id = g.away_team_id
    WHERE g.id IN (${marks})`).map(row => [row.id, `${row.away} at ${row.home}`]));
  const moved = closingMovements(db, entries);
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
      closing: moved.get(entry) ?? null,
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

// A whole-number line can push, so its probability is not the chance of winning among decided picks. Calibration and
// scoring leave those lines out, as the market check does.
const calibratable = entry => DECIDED.has(entry.result) && !Number.isInteger(entry.line);
const hasPrice = entry => Number.isFinite(entry.marketProbability);
const winRate = entries => (entries.length ? round(entries.filter(entry => entry.result === 'win').length / entries.length) : null);

// The model is judged on every settled half point pick in the band. The bookmaker can only be judged where a margin free price
// exists, so it carries its own count and its own hit rate.
function probabilityBands(entries) {
  return [...Map.groupBy(entries.filter(calibratable), entry => bandOf(entry.modelProbability))].sort(([a], [b]) => a - b)
    .map(([band, list]) => {
      const {profit, roi} = summarize(list);
      const priced = list.filter(hasPrice);
      return {low: band / 10, high: (band + 1) / 10, count: list.length,
        predicted: round(mean(list.map(entry => entry.modelProbability))), observed: winRate(list),
        priced: priced.length, bookmaker: round(mean(priced.map(entry => entry.marketProbability))),
        bookmakerObserved: winRate(priced), profit, roi};
    });
}

// Model and bookmaker are scored on exactly the same settled selections.
function scores(entries) {
  const priced = entries.filter(calibratable).filter(hasPrice);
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

const realDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const FILTERS = {
  from: realDay,
  to: realDay,
  day: realDay,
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
  if (filters.from && filters.to && filters.from > filters.to) return {error: 'from is invalid: it is after to'};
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
      && (band === null || (calibratable(entry) && bandOf(entry.modelProbability) === band)))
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
