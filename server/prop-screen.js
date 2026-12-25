'use strict';

// Screens stored two-way NBA player lines and grades the screen against box scores. It only reads, and it only uses a
// line or forecast that existed before the decision time, so a backtest cannot see the result it is judging.

const {finite, round, parseJson, probabilityAtLeast} = require('./prediction-core');
const {normalizeTwoWayOdds} = require('./market-math');
const {gradeSelection} = require('./prediction-backtest');

const MARKETS = new Set(['points', 'rebounds', 'assists', 'pra', 'pointsRebounds', 'assistsRebounds']);
const HEALTHY = new Set(['available', 'unknown', 'probable']);
const TIER_RANK = {A: 0, B: 1, C: 2};
// Fixed by provider, not read from stored rows: a row recorded later must not change an earlier result.
const STANDALONE_PROVIDERS = new Set(['sportybet']);
const HOUR_MS = 3_600_000;

// Own probability = 0.4 market (no vig) + 0.3 shrunk hit rate + 0.3 model. The market gets the most weight because
// the model has not been shown to beat it.
// Every probability is for a decided bet: an exact hit on a whole-number line is a push, as settlement treats it.
// `decided` counts the recent games that did not land on the line.
function scoreSide({side, line, marketProbability, estimate, deviation, hits, minutes, decided = 10}) {
  const over = probabilityAtLeast(estimate, deviation, Math.floor(line) + 0.5);
  const under = 1 - probabilityAtLeast(estimate, deviation, Math.ceil(line) - 0.5);
  const win = side === 'over' ? over : under;
  const pushProbability = Math.max(0, round(1 - over - under, 4));
  const modelProbability = over + under > 0 ? win / (over + under) : 0;
  const historyProbability = (hits + 5) / (decided + 10);
  const probability = 0.4 * marketProbability + 0.3 * historyProbability + 0.3 * modelProbability;
  const strict = minutes >= 28 && modelProbability >= marketProbability + 0.08
    && historyProbability >= marketProbability + 0.05;
  const loose = probability >= marketProbability + 0.02 && modelProbability >= marketProbability;
  return {modelProbability, historyProbability, probability, pushProbability, tier: strict ? 'A' : loose ? 'B' : 'C'};
}

const PRODUCT = "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.product') END";

// The newest price per player and market at the decision time. Equal capture times mean alternative lines, where the
// most balanced one is the main line. A price also has to be stored by the decision time, unless late imports are
// allowed, and `standalone` keeps verified standalone prices apart from SGM and unspecified ones.
function linesAt(db, {gameId, provider, capturedBy, oldest, storedBy, standalone}) {
  const rows = db.prepare(`SELECT m.player_id AS playerId, c.display_name AS name, m.market, m.line,
      m.over_odds AS overOdds, m.under_odds AS underOdds, m.captured_at AS capturedAt, m.imported_at AS importedAt,
      ${PRODUCT} AS product
    FROM market_lines m JOIN canonical_players c ON c.id = m.player_id
    WHERE m.game_id = ? AND m.provider = ? AND m.over_odds IS NOT NULL AND m.under_odds IS NOT NULL
      AND m.line IS NOT NULL`).all(gameId, provider);
  const balance = row => Math.abs(1 / row.overOdds - 1 / row.underOdds);
  const latest = new Map();
  let late = 0;
  for (const row of rows) {
    const captured = Date.parse(row.capturedAt);
    if (!MARKETS.has(row.market) || (row.product === 'standalone') !== standalone) continue;
    if (!(captured <= capturedBy && captured >= oldest)) continue;
    if (storedBy !== null && !(Date.parse(row.importedAt) <= storedBy)) { late++; continue; }
    const key = `${row.playerId}|${row.market}`;
    const current = latest.get(key);
    if (!current || (captured - current.captured || balance(current) - balance(row) || current.line - row.line) > 0) {
      latest.set(key, {...row, captured});
    }
  }
  return {lines: [...latest.values()], late};
}

function forecastsAt(db, {gameId, season, decision, runId}) {
  const rows = db.prepare(`SELECT p.id, p.run_id AS runId, p.player_id AS playerId, p.cutoff_at AS cutoffAt,
      p.generated_at AS generatedAt
    FROM player_predictions p JOIN prediction_runs r ON r.id = p.run_id
    WHERE p.game_id = ? AND r.sport = 'basketball' AND r.season = ? AND p.excluded_reason IS NULL
      AND (? IS NULL OR r.id = ?)`).all(gameId, season, runId, runId);
  const latest = new Map();
  for (const row of rows) {
    const cutoff = Date.parse(row.cutoffAt);
    const generated = Date.parse(row.generatedAt);
    if (!(cutoff <= decision && generated <= decision)) continue;
    const current = latest.get(row.playerId);
    if (!current || (cutoff - current.cutoff || generated - current.generated || row.runId.localeCompare(current.runId)) > 0) {
      latest.set(row.playerId, {...row, cutoff, generated});
    }
  }
  const read = db.prepare(`SELECT minutes_json AS minutes, production_json AS production,
      feature_snapshot_json AS feature, actual_json AS actual FROM player_predictions WHERE id = ?`);
  return new Map([...latest].map(([playerId, row]) => {
    const stored = read.get(row.id);
    return [playerId, {minutes: parseJson(stored.minutes, {}), production: parseJson(stored.production, {}),
      feature: parseJson(stored.feature, {}), actual: parseJson(stored.actual, null)}];
  }));
}

function candidateFor(line, forecast, side) {
  const {feature, minutes, production, actual} = forecast;
  if (!HEALTHY.has(feature.availability?.effectiveStatus)) return null;
  if (!(finite(feature.playProbability) >= 0.9)) return null;
  if (side === 'under' && (feature.teammateAbsence?.usageFactor ?? 1) > 1.03) return null;
  const expectedMinutes = finite(minutes.estimate);
  const estimate = finite(production[line.market]?.estimate);
  const deviation = finite(production[line.market]?.deviation);
  const recent = (feature.recent || []).slice(0, 10).map(game => finite(game[line.market]));
  if (expectedMinutes === null || expectedMinutes < 25 || estimate === null || !deviation) return null;
  if (recent.length < 10 || recent.includes(null)) return null;
  const average = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  if (Math.abs(estimate - average) > 0.25 * average) return null;
  const fair = normalizeTwoWayOdds(line.overOdds, line.underOdds);
  if (!fair) return null;
  const marketProbability = side === 'over' ? fair.overProbability : fair.underProbability;
  const odds = side === 'over' ? line.overOdds : line.underOdds;
  const hits = recent.filter(value => side === 'over' ? value > line.line : value < line.line).length;
  const decided = recent.filter(value => value !== line.line).length;
  const scored = scoreSide({side, line: line.line, marketProbability, estimate, deviation, hits, decided,
    minutes: expectedMinutes});
  // Picks are chosen before anyone knows whether a result was recorded, so a missing box score stays a candidate.
  const grade = gradeSelection({market: line.market, line: line.line, side, odds}, actual)
    || {status: 'unsettled', actualValue: null, profit: 0};
  return {playerId: line.playerId, name: line.name, market: line.market, line: line.line, side, odds,
    capturedAt: line.capturedAt, estimate, average, minutes: expectedMinutes, hits, marketProbability, ...scored,
    expectedValue: (1 - scored.pushProbability) * (scored.probability * odds - 1), ...grade};
}

function pickPerGame(candidates, {perGame = 2} = {}) {
  const ranked = [...candidates].sort((left, right) => TIER_RANK[left.tier] - TIER_RANK[right.tier]
    || right.expectedValue - left.expectedValue
    || left.playerId.localeCompare(right.playerId) || left.market.localeCompare(right.market));
  const players = new Set();
  const counts = new Map();
  return ranked.filter(item => {
    const count = counts.get(item.gameId) || 0;
    const player = `${item.gameId}|${item.playerId}`;
    if (count >= perGame || players.has(player)) return false;
    players.add(player);
    counts.set(item.gameId, count + 1);
    return true;
  });
}

// Wilson 95% interval. Legs from one game move together, so the real uncertainty is wider than this.
function interval(wins, total) {
  if (!total) return [0, 0];
  const z = 1.96;
  const share = wins / total;
  const scale = 1 + z * z / total;
  const centre = (share + z * z / (2 * total)) / scale;
  const margin = z * Math.sqrt(share * (1 - share) / total + z * z / (4 * total * total)) / scale;
  return [round(centre - margin, 3), round(centre + margin, 3)];
}

function summarize(items) {
  const settled = items.filter(item => item.status === 'won' || item.status === 'lost');
  const wins = settled.filter(item => item.status === 'won').length;
  const profit = settled.reduce((sum, item) => sum + item.profit, 0);
  // A push returns the stake: it counts as money staked, but it is neither a win nor a loss.
  const pushes = items.filter(item => item.status === 'push').length;
  const staked = settled.length + pushes;
  return {settled: settled.length, wins, pushes,
    voids: items.filter(item => item.status === 'void').length,
    unsettled: items.filter(item => item.status === 'unsettled').length,
    hitRate: settled.length ? round(wins / settled.length, 3) : null,
    expectedWins: round(settled.reduce((sum, item) => sum + item.probability, 0), 1),
    roi: staked ? round(profit / staked, 3) : null,
    interval: interval(wins, settled.length)};
}

function bands(items, value, edges) {
  return edges.slice(0, -1).map((low, index) => {
    const high = edges[index + 1];
    return {from: low, to: high, ...summarize(items.filter(item => value(item) >= low && value(item) < high))};
  });
}

function runPropBacktest(db, {provider = 'stake-sportsbook', season = '2026/27', side = 'over', perGame = 2,
  leadMinutes = 30, maxAgeHours = 36, from = null, to = null, linesAsOf = null, runId = null, lateImports = false,
  quotes = STANDALONE_PROVIDERS.has(provider) ? 'standalone' : 'not-standalone'} = {}) {
  const games = db.prepare(`SELECT g.id, g.scheduled_at AS scheduledAt, h.name AS home, a.name AS away
    FROM games g JOIN canonical_teams h ON h.id = g.home_team_id JOIN canonical_teams a ON a.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND EXISTS (SELECT 1 FROM market_lines m WHERE m.game_id = g.id AND m.provider = ? AND m.player_id IS NOT NULL)`)
    .all(season, provider)
    .map(game => ({...game, tip: Date.parse(game.scheduledAt)}))
    .filter(game => (!from || game.tip >= Date.parse(from)) && (!to || game.tip < Date.parse(to)))
    .sort((left, right) => left.tip - right.tip);

  const candidates = [];
  let lateRows = 0;
  for (const game of games) {
    const decision = game.tip - leadMinutes * 60_000;
    const linesBy = linesAsOf ? Math.min(decision, Date.parse(linesAsOf)) : decision;
    const {lines, late} = linesAt(db, {gameId: game.id, provider, capturedBy: linesBy,
      oldest: decision - maxAgeHours * HOUR_MS, storedBy: lateImports ? null : decision,
      standalone: quotes === 'standalone'});
    lateRows += late;
    if (!lines.length) continue;
    const forecasts = forecastsAt(db, {gameId: game.id, season, decision, runId});
    for (const line of lines) {
      const forecast = forecasts.get(line.playerId);
      const item = forecast && candidateFor(line, forecast, side);
      if (item) candidates.push({gameId: game.id, scheduledAt: game.scheduledAt, game: `${game.away} @ ${game.home}`, ...item});
    }
  }

  const picks = pickPerGame(candidates, {perGame})
    .sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt) || left.game.localeCompare(right.game));
  // An NBA night runs past midnight UTC, so a slate is the date six hours before tip-off.
  const slate = item => new Date(Date.parse(item.scheduledAt) - 6 * HOUR_MS).toISOString().slice(0, 10);
  const summary = {
    picks: summarize(picks),
    tiers: Object.fromEntries(Object.keys(TIER_RANK).map(tier => [tier, summarize(picks.filter(item => item.tier === tier))])),
    everyLine: summarize(candidates),
    strictPool: summarize(candidates.filter(item => item.tier === 'A')),
    byHits: bands(candidates, item => item.hits, [0, 5, 7, 9, 11]),
    byModelGap: bands(candidates, item => item.modelProbability - item.marketProbability, [-1, 0, 0.1, 0.2, 1]),
    byMarketProbability: bands(candidates, item => item.marketProbability, [0, 0.45, 0.55, 0.65, 1]),
    bySlate: [...new Set(picks.map(slate))].sort()
      .map(date => ({slate: date, ...summarize(picks.filter(item => slate(item) === date))})),
  };
  return {options: {provider, season, side, perGame, leadMinutes, maxAgeHours, from, to, linesAsOf, runId, lateImports, quotes},
    lateRows,
    games: new Set(candidates.map(item => item.gameId)).size, candidates, picks, summary};
}

module.exports = {runPropBacktest, scoreSide, pickPerGame, summarize};
