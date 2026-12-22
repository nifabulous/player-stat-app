'use strict';

const {normalizeTwoWayOdds} = require('./market-math');
const {analyzePaper} = require('./paper-analysis');
const {forecastAudit} = require('./nba-forecast-audit');
const {classifyProduct} = require('./agents/three-pm-eval');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');

function settle(actual, pick) {
  if (!actual) return 'pending';
  if (actual.played === false || actual.status === 'did-not-play') return 'void';
  const value = actual[pick.market];
  if (!Number.isFinite(value)) return 'missing';
  if (value === pick.line) return 'push';
  return (pick.side === 'over' ? value > pick.line : value < pick.line) ? 'win' : 'loss';
}

function summarize(entries) {
  const counts = {win: 0, loss: 0, push: 0, void: 0, pending: 0, missing: 0};
  let profit = 0;
  let error = 0;
  for (const entry of entries) {
    counts[entry.result]++;
    if (entry.result !== 'win' && entry.result !== 'loss') continue;
    const won = entry.result === 'win';
    profit += won ? entry.odds - 1 : -1;
    error += (entry.modelProbability - Number(won)) ** 2;
  }
  const decisions = counts.win + counts.loss;
  const units = decisions + counts.push;
  return {...counts, units, profit: +profit.toFixed(4), roi: units ? profit / units : null,
    hitRate: decisions ? counts.win / decisions : null, brier: decisions ? error / decisions : null};
}

function validPick(pick) {
  return Boolean(pick) && !pick.stale && ['under', 'over'].includes(pick.side)
    && Number.isFinite(pick.line) && Number.isFinite(pick.odds) && pick.odds > 1
    && Number.isFinite(pick.modelProbability) && pick.modelProbability >= 0 && pick.modelProbability <= 1;
}

function eligibleQuote(snapshot, pick, cutoff) {
  if (!validPick(pick)) return null;
  const market = snapshot.markets?.[pick.market];
  if (!market) return null;
  return [market, ...(market.alternatives || [])].find(option => {
    const side = option?.[pick.side];
    const captured = Date.parse(option?.capturedAt);
    return option?.line === pick.line && side?.odds === pick.odds && !option.stale && !side.stale
      && captured <= cutoff && cutoff - captured <= 36 * 3600000;
  });
}

function paperReport(db, season, {model = null} = {}) {
  const rows = db.prepare(`SELECT p.id, p.game_id, p.player_id, p.generated_at, p.cutoff_at,
      g.scheduled_at, p.feature_snapshot_json, p.actual_json
    FROM player_predictions p JOIN prediction_runs r ON p.run_id = r.id JOIN games g ON p.game_id = g.id
    WHERE r.sport = 'basketball' AND r.season = ? AND g.league = 'NBA' AND p.excluded_reason IS NULL
      AND json_array_length(p.feature_snapshot_json, '$.recommendedMarkets') > 0
      ${model ? 'AND r.model_name = ? AND r.model_version = ?' : ''}
    ORDER BY julianday(p.generated_at), p.id`).iterate(season, ...(model ? [model.name, model.version] : []));
  const seen = new Set();
  const entries = [];
  // Valid pregame picks with no matching saved price from before the forecast cutoff.
  const unpriced = new Map();
  let rejected = 0;
  let repeated = 0;
  for (const row of rows) {
    const snapshot = JSON.parse(row.feature_snapshot_json);
    const cutoff = Date.parse(row.cutoff_at);
    const generated = Date.parse(row.generated_at);
    for (const pick of snapshot.recommendedMarkets) {
      const quote = eligibleQuote(snapshot, pick, cutoff);
      const pregame = cutoff <= generated && generated < Date.parse(row.scheduled_at);
      if (!quote || !pregame) {
        rejected++;
        if (pregame && validPick(pick)) {
          unpriced.set(JSON.stringify([row.game_id, row.player_id, pick.market]),
            {market: pick.market, line: pick.line, gameId: row.game_id, scheduledAt: row.scheduled_at,
              result: settle(JSON.parse(row.actual_json), pick)});
        }
        continue;
      }
      // Lock the first selection before looking at the outcome, even if the line or side changes.
      const key = JSON.stringify([row.game_id, row.player_id, pick.market]);
      if (seen.has(key)) { repeated++; continue; }
      seen.add(key);
      const fair = normalizeTwoWayOdds(quote.over?.odds, quote.under?.odds);
      entries.push({scheduledAt: row.scheduled_at, marketProbability: fair?.[pick.side + 'Probability'] ?? null,
        predictionId: row.id, gameId: row.game_id, playerId: row.player_id,
        generatedAt: row.generated_at, capturedAt: quote.capturedAt, provider: quote.provider,
        product: classifyProduct(quote.product, quote.sourceUrl),
        market: pick.market, side: pick.side, line: pick.line, odds: pick.odds,
        modelProbability: pick.modelProbability, result: settle(JSON.parse(row.actual_json), pick),
        expected: snapshot.markets[pick.market].estimate ?? null, actual: JSON.parse(row.actual_json)?.[pick.market] ?? null});
    }
  }
  const byMarket = Object.fromEntries(Object.entries(Object.groupBy(entries, entry => entry.market))
    .map(([market, group]) => [market, summarize(group)]));
  return {season, games: new Set(entries.map(entry => entry.gameId)).size, selections: entries.length,
    rejected, repeated, totals: summarize(entries), byMarket, analysis: analyzePaper(entries, summarize), entries,
    unpricedPicks: [...unpriced].filter(([key]) => !seen.has(key)).map(([, pick]) => pick)};
}

if (require.main === module) {
  const db = new DatabaseSync(process.env.PSL_DB || path.join(__dirname, '../data/app.db'), {readOnly: true});
  try {
    const report = paperReport(db, process.env.PSL_BASKETBALL_SEASON || '2026/27');
    const details = process.argv.includes('--details');
    report.audit = forecastAudit(db, report.season, report.entries, details);
    if (!details) { delete report.entries; delete report.unpricedPicks; }
    console.log(JSON.stringify(report, null, 2));
  } finally { db.close(); }
}

module.exports = {paperReport};
