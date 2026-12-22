'use strict';

// Read-only report: has any market earned a place in the pick gate's registry?
// The earlier half of each market's dates sets one model weight. The later half tests
// that weight against the bookmaker's margin-free probability. Only the current model version
// counts, because its recommendation rule is the one that approval would use. Picks from the same game
// move together, so every interval is clustered by game.

const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {normalizeTwoWayOdds, normalizeThreeWayOdds} = require('./market-math');
const nba = require('./prediction-core');
const football = require('./football-predictions');
const {parseJson, clamp, round} = nba;
const {blendWithMarket} = require('./pick-gate');
const {paperReport} = require('./nba-paper-report');

const REQUIREMENTS = Object.freeze({
  minTraining: 100, minHeldOut: 200, minGames: 30, minBets: 100,
  // Share of held-out picks with a complete price saved before the forecast cutoff.
  minPriceCoverage: 0.95,
  // The t value for 0.1% one-sided with 30 games, the fewest allowed, so more games only make it stricter.
  // Across at most 50 rows, the chance of any false pass stays under 5%.
  z: 3.4, maxRows: 50,
});
const WEIGHTS = Array.from({length: 21}, (_, index) => index / 20);

function logLoss(probability, won) {
  const p = clamp(probability, 0.001, 0.999);
  return -Math.log(won ? p : 1 - p);
}

function fitModelWeight(rows) {
  let best = {weight: 0, loss: Infinity};
  for (const weight of WEIGHTS) {
    const loss = rows.reduce((sum, row) =>
      sum + logLoss(blendWithMarket(row.marketProbability, row.modelProbability, weight), row.won), 0);
    // Prefer the bookmaker unless the improvement is real.
    if (loss < best.loss - 1e-9) best = {weight, loss};
  }
  return best.weight;
}

function clusteredMean(items, z) {
  if (!items.length) return {count: 0, games: 0, mean: null, lower: null};
  const mean = items.reduce((sum, item) => sum + item.value, 0) / items.length;
  const residuals = new Map();
  for (const item of items) residuals.set(item.cluster, (residuals.get(item.cluster) || 0) + item.value - mean);
  const games = residuals.size;
  const squares = [...residuals.values()].reduce((sum, value) => sum + value ** 2, 0);
  const error = games > 1 ? Math.sqrt(squares * games / (games - 1)) / items.length : Infinity;
  return {count: items.length, games, mean: round(mean, 5), lower: games > 1 ? round(mean - z * error, 5) : null};
}

function assessMarket(rows, requirements = REQUIREMENTS, skipped = []) {
  const {minTraining, minHeldOut, minGames, minBets, minPriceCoverage, z} = requirements;
  const byDate = Map.groupBy([...rows].sort((a, b) => a.at - b.at), row => new Date(row.at).toISOString().slice(0, 10));
  const training = [];
  const heldOut = [];
  for (const today of byDate.values()) {
    (training.length < Math.max(minTraining, rows.length / 2) ? training : heldOut).push(...today);
  }
  // The later half judges this one fixed weight, so a proven weight is exactly the weight that was tested.
  const modelWeight = training.length >= minTraining ? fitModelWeight(training) : null;
  const gains = [];
  const bets = [];
  for (const row of heldOut) {
    const probability = blendWithMarket(row.marketProbability, row.modelProbability, modelWeight);
    gains.push({cluster: row.cluster, value: logLoss(row.marketProbability, row.won) - logLoss(probability, row.won)});
    if (modelWeight > 0 && probability * row.odds > 1) bets.push({cluster: row.cluster, value: row.won ? row.odds - 1 : -1});
  }
  const gain = clusteredMean(gains, z);
  const roi = clusteredMean(bets, z);
  const enough = gain.count >= minHeldOut && gain.games >= minGames;
  const beatsMarket = gain.lower > 0 && roi.count >= minBets && roi.games >= minGames && roi.lower > 0;
  // Picks dropped for lack of a complete, timely price must not hide a biased sample in the period that decides the status.
  // That period starts on the day after the last training date, even if no pick that day has a price.
  const lastTrainingDate = training.length ? new Date(training.at(-1).at).toISOString().slice(0, 10) : '';
  const missing = skipped.filter(row => new Date(row.at).toISOString().slice(0, 10) > lastTrainingDate).length;
  const covered = heldOut.length >= minPriceCoverage * (heldOut.length + missing);
  return {settled: rows.length, skipped: skipped.length, dates: byDate.size, modelWeight, gain, roi,
    status: !enough ? 'collecting' : !beatsMarket ? 'not-proven' : covered ? 'proven' : 'prices-missing'};
}

function assessEvidence(rows, requirements = REQUIREMENTS) {
  const cohortOf = row => row.cohort || 'recommended';
  const groups = Map.groupBy(rows.filter(row => !row.skipped), row => JSON.stringify([row.key, row.product, cohortOf(row)]));
  const tested = [...groups.keys()].filter(key => JSON.parse(key)[2] === 'recommended').length;
  if (tested > requirements.maxRows) throw new Error(`The evidence limits allow for ${requirements.maxRows} rows, not ${tested}. Raise z before you add markets.`);
  // A skipped pick has no trusted price type, so it counts against every price type in its market.
  const skipped = Map.groupBy(rows.filter(row => row.skipped), row => JSON.stringify([row.key, cohortOf(row)]));
  const otherPriceTypes = new Set(rows.filter(row => row.product && row.product !== 'standalone').map(row => row.key));
  // A market with only skipped picks still gets a row.
  for (const [group, picks] of skipped) {
    const [market, cohort] = JSON.parse(group);
    if (![...groups.keys()].some(key => { const [m, , c] = JSON.parse(key); return m === market && c === cohort; })) {
      groups.set(JSON.stringify([market, picks[0].product || 'unspecified', cohort]), []);
    }
  }
  return [...groups].map(([group, entries]) => {
    const [market, product, cohort] = JSON.parse(group);
    const result = assessMarket(entries, requirements, skipped.get(JSON.stringify([market, cohort])));
    // Same-game and unlabelled prices never prove a market. Approval covers the whole market, so one
    // such price type also blocks a standalone row.
    if (result.status === 'proven' && otherPriceTypes.has(market)) result.status = 'check-price-type';
    // The gate receives only recommended picks, so results over every outcome are context, never proof.
    if (cohort !== 'recommended') result.status = 'context-only';
    return {market, product, cohort, ...result};
  }).sort((a, b) => a.market.localeCompare(b.market) || a.product.localeCompare(b.product) || b.cohort.localeCompare(a.cohort));
}

function basketballEvidence(db, season) {
  // paperReport() keeps only prices captured at or before the forecast cutoff, and forecasts made
  // before the game. It lists the valid picks it dropped for lack of such a price as unpricedPicks.
  const {entries, unpricedPicks} = paperReport(db, season, {model: {name: nba.MODEL_NAME, version: nba.MODEL_VERSION}});
  // Whole-number lines can push, so their two probabilities are not directly comparable.
  const scored = pick => ['win', 'loss'].includes(pick.result) && !Number.isInteger(pick.line);
  return [
    ...entries.filter(scored).map(entry => ({key: `basketball:${entry.market}`, product: entry.product, cluster: entry.gameId,
      at: Date.parse(entry.scheduledAt), modelProbability: entry.modelProbability,
      marketProbability: entry.marketProbability, odds: entry.odds, won: entry.result === 'win',
      // A one-sided price has no margin-free probability. The gate rejects it too.
      skipped: entry.marketProbability === null})),
    ...unpricedPicks.filter(scored).map(pick => ({key: `basketball:${pick.market}`, cluster: pick.gameId,
      at: Date.parse(pick.scheduledAt), skipped: true})),
  ];
}

function footballEvidence(db) {
  // League matches only: cup scores can include extra time, which these markets exclude.
  const rows = db.prepare(`SELECT p.match_id AS matchId, p.forecast_json AS forecastJson, m.kickoff_time AS kickoff,
      p.cutoff_at AS cutoffAt,
      m.home_score AS home, m.away_score AS away
    FROM football_predictions p
    JOIN football_prediction_runs r ON r.id = p.run_id
    JOIN football_matches m ON m.id = p.match_id
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_competitions c ON c.id = s.competition_id
    WHERE r.model_name = ? AND r.model_version = ? AND c.kind = 'league' AND m.status = 'finished' AND m.home_score IS NOT NULL AND m.away_score IS NOT NULL
      AND julianday(r.generated_at) < julianday(m.kickoff_time)
      AND julianday(p.generated_at) < julianday(m.kickoff_time) AND julianday(p.cutoff_at) < julianday(m.kickoff_time)
      AND julianday(p.cutoff_at) <= julianday(p.generated_at)
    ORDER BY julianday(p.generated_at), p.id`).all(football.MODEL_NAME, football.MODEL_VERSION);
  const latest = new Map(rows.map(row => [row.matchId, row]));
  const evidence = [];
  for (const row of latest.values()) {
    const forecast = parseJson(row.forecastJson, {});
    const quotes = forecast.marketOdds || {};
    const fair = {
      result: normalizeThreeWayOdds(quotes.result?.home, quotes.result?.draw, quotes.result?.away),
      total25: normalizeTwoWayOdds(quotes.total25?.over, quotes.total25?.under),
    };
    const goals = row.home + row.away;
    const winners = {result: row.home > row.away ? 'home' : row.home < row.away ? 'away' : 'draw', total25: goals > 2.5 ? 'over' : 'under'};
    for (const pick of forecast.recommendations || []) {
      const marketProbability = fair[pick.market]?.[`${pick.selection}Probability`] ?? null;
      if (!winners[pick.market] || !Number.isFinite(pick.probability)) continue;
      // marketOdds() in football-predictions.js loads only prices captured at or before this same
      // cutoff_at, so it is the decision time. Skipped rows are early forecasts with no recorded price time.
      const capturedAt = Date.parse(quotes.markets?.[pick.market]?.capturedAt || quotes.capturedAt || '');
      const entry = {key: `football:${pick.market}`, product: 'unspecified', cluster: row.matchId, at: Date.parse(row.kickoff),
        modelProbability: pick.probability, marketProbability, odds: pick.odds, won: winners[pick.market] === pick.selection,
        skipped: Boolean(quotes.stale) || marketProbability === null || !(pick.odds > 1) || !(capturedAt <= Date.parse(row.cutoffAt))};
      // `recommended` was saved with the forecast, before kickoff, by a fixed rule: an edge of at least
      // 5 points and positive expected value. Only those picks reach the gate and can prove a market.
      evidence.push({...entry, cohort: 'all-outcomes'});
      if (pick.recommended) evidence.push({...entry, cohort: 'recommended'});
    }
  }
  return evidence;
}

if (require.main === module) {
  const db = new DatabaseSync(process.env.PSL_DB || path.join(__dirname, '../data/app.db'), {readOnly: true});
  try {
    const season = process.env.PSL_BASKETBALL_SEASON || '2026/27';
    const report = assessEvidence([...basketballEvidence(db, season), ...footballEvidence(db)]);
    if (process.argv.includes('--json')) console.log(JSON.stringify({season, requirements: REQUIREMENTS, markets: report}, null, 2));
    else {
      const percent = value => value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
      console.table(report.map(row => ({market: row.market, price: row.product, picks: row.cohort, settled: row.settled, skipped: row.skipped, dates: row.dates,
        weight: row.modelWeight, 'held out': row.gain.count, games: row.gain.games, 'gain per pick': row.gain.mean,
        'gain lower': row.gain.lower, bets: row.roi.count, ROI: percent(row.roi.mean), 'ROI lower': percent(row.roi.lower), status: row.status})));
    }
  } finally { db.close(); }
}

module.exports = {REQUIREMENTS, fitModelWeight, clusteredMean, assessMarket, assessEvidence, basketballEvidence, footballEvidence};
