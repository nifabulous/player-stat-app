'use strict';

/**
 * Exports stored pregame football forecasts paired with two-sided SportyBet over/under quotes, one JSON line per
 * forecast and line, in the input format of ml/market_stacking.py:
 *
 *   node server/football-stacking-export.js --db data/app.db --competition "Premier League" --out pl.jsonl
 *   python3 ml/market_stacking.py --sport football --market total_goals --input pl.jsonl
 *
 * Nothing is forecast again. The model probability for a line is computed from the forecast as stored when it was
 * generated (expected goals with its Dixon-Coles rho, expected corners and cards, the goal kick forecast), so data
 * that arrived later cannot leak in. Forecasts store the corner and card count distributions they were made with;
 * older forecasts predate that and their corner and card lines use the current defaults. For model 2.0 those match
 * what was in effect; model 1.x card lines then used a wider dispersion. Those rows carry probabilitySource 'pinned',
 * and --frozen-only leaves them out. Goal lines need only the stored rho; a forecast without one is 'pinned' too.
 *
 * Only quotes captured and written to the database at or before the forecast's cutoff, and captured no more than
 * --max-quote-age-hours before it, are paired. The over and under prices must come from the same capture. Whole
 * and quarter lines are skipped, because the evaluator scores half lines only. The write time comes from the quote's
 * imported_at column (migration 034). Rows written before that column existed have no known write
 * time and are skipped, unless --assume-imported-at-capture is given; those rows then carry
 * importedAtSource 'captured_at', because the only writer, the capture cycle, stamps its own start time. Goal lines settle when the result was observed, or failing that when the forecast was settled. Team
 * statistics (corners, cards, goal kicks) have no arrival time of their own, so their lines take the export time:
 * the evaluator then never trains on them before that moment, which is late but never early.
 *
 * Each row also carries the line's closing price (closeOver, closeUnder, closeCaptured): the last pair from the same
 * source captured after the paired quote and before kickoff, or null. It is for closing-line value only.
 *
 * Skipped forecasts and lines are counted on stderr. --include-skips also writes them as {skip: reason} records,
 * which the evaluator adds to its coverage counts.
 *
 * The database is opened read-only, and never migrated.
 */

const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {modelProbabilityForQuote} = require('./football-quote-model');
const {hasImportedAtColumn} = require('./football-market-quotes');
const {actualValueFor, statsForMatch, familyFor, selectionFor} = require('./football-market-evaluation');

const SOURCE = 'sportybet';
const PRODUCT = 'standalone';
const DEFAULT_MAX_QUOTE_AGE_HOURS = 24;
const OVER_UNDER_FAMILIES = Object.freeze([
  'total_goals', 'home_goals_total', 'away_goals_total',
  'corners_total', 'home_corners_total', 'away_corners_total',
  'cards_total', 'home_cards_total', 'away_cards_total',
  'goal_kicks_total', 'home_goal_kicks_total', 'away_goal_kicks_total',
]);
const COUNT_FAMILIES_WITH_STORED_DISTRIBUTIONS = /corners|cards/;
const TEAM_STAT_FAMILIES = /corners|cards|goal_kicks/;

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function time(value) {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : null;
}

function isHalfLine(line) {
  return line !== null && Math.abs(Math.abs(line % 1) - 0.5) < 1e-9;
}

// Whether the forecast stored everything needed to price this family: the corner and card distributions, the goal
// kick forecast's own dispersion, or the Dixon-Coles rho for goal lines.
function parametersStored(family, forecast) {
  if (COUNT_FAMILIES_WITH_STORED_DISTRIBUTIONS.test(family)) return Boolean(forecast.lineDistributions);
  if (family.includes('goal_kicks')) return Boolean(forecast.goalKicks);
  return finiteNumber(forecast.model?.rho) !== null;
}

function entityFor(family, forecast) {
  if (family.startsWith('home_')) return forecast.homeTeamId;
  if (family.startsWith('away_')) return forecast.awayTeamId;
  return 'match';
}

function listForecasts(db, {competition = null, from = null, to = null} = {}) {
  const where = ["r.status = 'succeeded'"];
  const params = [];
  if (competition) { where.push('c.name = ?'); params.push(competition); }
  if (from) { where.push('m.kickoff_time >= ?'); params.push(from); }
  if (to) { where.push('m.kickoff_time < ?'); params.push(to); }
  return db.prepare(`SELECT p.id AS predictionId, p.run_id AS runId, p.match_id AS matchId,
      p.generated_at AS generatedAt, p.cutoff_at AS cutoffAt, p.forecast_json AS forecastJson, p.settled_at AS settledAt,
      r.model_name AS modelName, r.model_version AS modelVersion,
      m.kickoff_time AS kickoffTime, m.home_score AS homeScore, m.away_score AS awayScore,
      m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId, m.result_observed_at AS resultObservedAt,
      c.name AS competition, c.kind AS competitionKind
    FROM football_predictions p
      JOIN football_prediction_runs r ON r.id = p.run_id
      JOIN football_matches m ON m.id = p.match_id
      JOIN football_seasons s ON s.id = m.season_id
      JOIN football_competitions c ON c.id = s.competition_id
    WHERE ${where.join(' AND ')}
    ORDER BY m.kickoff_time, p.generated_at, p.id`).all(...params);
}

// Over and under prices for one line, taken in the same capture, grouped by match.
function pairedQuotesByMatch(db, matchIds) {
  const byMatch = new Map();
  const markets = OVER_UNDER_FAMILIES.map(() => '?').join(', ');
  const importedAt = hasImportedAtColumn(db) ? 'imported_at' : 'NULL';
  const select = db.prepare(`SELECT id, match_id AS matchId, source, snapshot, market, line, selection, odds,
      captured_at AS capturedAt, ${importedAt} AS importedAt
    FROM football_market_quotes
    WHERE match_id = ? AND bookmaker = ? AND market IN (${markets}) AND line IS NOT NULL AND captured_at IS NOT NULL
    ORDER BY captured_at, id`);
  for (const matchId of matchIds) {
    const groups = new Map();
    for (const quote of select.all(matchId, SOURCE, ...OVER_UNDER_FAMILIES)) {
      const family = familyFor(quote);
      const side = selectionFor(quote.selection);
      const line = finiteNumber(quote.line);
      if (!family || (side !== 'over' && side !== 'under') || line === null) continue;
      // Both sides must come from one capture: the same source, snapshot and capture time.
      const key = `${quote.source}|${quote.snapshot}|${family}|${line}|${quote.capturedAt}`;
      const group = groups.get(key) || {family, line, source: quote.source, capturedAt: quote.capturedAt, over: [], under: []};
      group[side].push(quote);
      groups.set(key, group);
    }
    const pairs = [];
    for (const group of groups.values()) {
      // Two prices for one side in a single capture cannot be told apart, so the line is left out.
      if (group.over.length !== 1 || group.under.length !== 1) continue;
      const over = finiteNumber(group.over[0].odds);
      const under = finiteNumber(group.under[0].odds);
      if (!(over > 1) || !(under > 1)) continue;
      // The pair was in the database only once both sides were written.
      const written = [group.over[0].importedAt, group.under[0].importedAt];
      const importedAt = written.every(value => time(value) !== null)
        ? written.reduce((a, b) => (time(a) >= time(b) ? a : b)) : null;
      pairs.push({family: group.family, line: group.line, source: group.source, capturedAt: group.capturedAt, importedAt, over, under,
        quoteIds: [group.over[0].id, group.under[0].id]});
    }
    byMatch.set(matchId, pairs);
  }
  return byMatch;
}

// The latest pair for each family and line that the forecast could have seen: captured within the age limit and
// written to the database, both at or before the cutoff. Without pairs, says why.
function pairsKnownAtCutoff(pairs, cutoffMs, maxAgeHours, {assumeImportedAtCapture = false} = {}) {
  const earliest = cutoffMs - maxAgeHours * 3_600_000;
  const latest = new Map();
  let captured = 0;
  let unknownImport = 0;
  for (const pair of pairs) {
    const capturedMs = time(pair.capturedAt);
    if (capturedMs === null || capturedMs > cutoffMs || capturedMs < earliest) continue;
    captured += 1;
    const importedAt = pair.importedAt || (assumeImportedAtCapture ? pair.capturedAt : null);
    const importedMs = time(importedAt);
    if (importedMs === null) { unknownImport += 1; continue; }
    if (importedMs > cutoffMs || importedMs < capturedMs) continue;
    const key = `${pair.family}|${pair.line}`;
    const current = latest.get(key);
    if (!current || capturedMs > time(current.capturedAt)) {
      latest.set(key, {...pair, importedAt, importedAtSource: pair.importedAt ? 'imported_at' : 'captured_at'});
    }
  }
  const known = [...latest.values()];
  let reason = null;
  if (!known.length) reason = !captured ? 'no-paired-quote' : unknownImport === captured ? 'missing-import-time' : 'not-written-by-cutoff';
  return {pairs: known, reason};
}

// The last price for the same line and source captured after the forecast's pair and before kickoff: the closing price
// for closing-line value. It describes how the market moved afterwards and is never a forecast input.
function closingPair(pairs, known, startMs) {
  const after = time(known.capturedAt);
  let best = null;
  for (const pair of pairs) {
    if (pair.family !== known.family || pair.line !== known.line || pair.source !== known.source) continue;
    const captured = time(pair.capturedAt);
    if (captured === null || captured <= after || captured >= startMs) continue;
    if (!best || captured > time(best.capturedAt)) best = pair;
  }
  return best;
}

function exportFootballStackingRows(db, {
  competition = null, from = null, to = null, maxQuoteAgeHours = DEFAULT_MAX_QUOTE_AGE_HOURS, frozenOnly = false,
  includeSkips = false, assumeImportedAtCapture = false,
} = {}) {
  // Team statistics settle at the real export time; no caller can set it.
  const exportedAt = new Date().toISOString();
  const forecasts = listForecasts(db, {competition, from, to});
  const quotes = pairedQuotesByMatch(db, [...new Set(forecasts.map(row => row.matchId))]);
  const statsCache = new Map();
  const rows = [];
  const counts = {forecasts: forecasts.length, rows: 0};
  const skip = (reason, detail) => {
    counts[reason] = (counts[reason] || 0) + 1;
    // The evaluator counts {skip} records in its coverage diagnostics; they are written only when asked for.
    if (includeSkips) rows.push({skip: reason, ...detail});
  };

  for (const row of forecasts) {
    const event = row.matchId;
    let forecast;
    try { forecast = JSON.parse(row.forecastJson); } catch { forecast = null; }
    if (!forecast) { skip('unreadable-forecast', {event}); continue; }
    const generatedMs = time(row.generatedAt);
    const cutoffMs = time(row.cutoffAt);
    const startMs = time(row.kickoffTime);
    if (generatedMs === null || cutoffMs === null || startMs === null) { skip('missing-time', {event}); continue; }
    // Quotes are paired up to the cutoff, so the cutoff itself must not be later than generation or kickoff.
    if (cutoffMs > generatedMs) { skip('cutoff-after-generation', {event}); continue; }
    if (generatedMs >= startMs) { skip('generated-at-or-after-start', {event}); continue; }
    if (finiteNumber(row.homeScore) === null || finiteNumber(row.awayScore) === null) { skip('unsettled-match', {event}); continue; }
    const resultSettled = row.resultObservedAt || row.settledAt;
    if (time(resultSettled) === null) { skip('missing-settlement-time', {event}); continue; }
    const {pairs: known, reason} = pairsKnownAtCutoff(quotes.get(event) || [], cutoffMs, maxQuoteAgeHours, {assumeImportedAtCapture});
    if (reason) { skip(reason, {event}); continue; }
    if (!statsCache.has(event)) statsCache.set(event, statsForMatch(db, event));
    const stats = statsCache.get(event);

    for (const pair of known) {
      const detail = {event, market: pair.family, line: pair.line};
      if (!isHalfLine(pair.line)) { skip('not-a-half-line', detail); continue; }
      const stored = parametersStored(pair.family, forecast);
      if (frozenOnly && !stored) { skip('distributions-not-stored', detail); continue; }
      const modeled = modelProbabilityForQuote({forecast, family: pair.family, selection: 'over', line: pair.line});
      const raw = finiteNumber(modeled?.probability);
      if (raw === null) { skip('no-model-probability', detail); continue; }
      const actual = actualValueFor({family: pair.family, match: row, stats});
      if (actual.skip) { skip(actual.skip, detail); continue; }
      const teamStat = TEAM_STAT_FAMILIES.test(pair.family);
      const close = closingPair(quotes.get(event) || [], pair, startMs);
      const settled = teamStat ? exportedAt : resultSettled;
      rows.push({
        sport: 'football', event, entity: entityFor(pair.family, row), market: pair.family,
        source: SOURCE, product: PRODUCT, line: pair.line, over: pair.over, under: pair.under, raw,
        captured: pair.capturedAt, imported: pair.importedAt, importedAtSource: pair.importedAtSource, cutoff: row.cutoffAt, generated: row.generatedAt,
        start: row.kickoffTime, actual: actual.value, settled,
        settledAtSource: teamStat ? 'export-time' : row.resultObservedAt ? 'result-observed' : 'forecast-settled',
        competition: row.competition, modelName: row.modelName, modelVersion: row.modelVersion,
        probabilitySource: stored ? 'frozen' : 'pinned', predictionId: row.predictionId, runId: row.runId,
        quoteIds: pair.quoteIds,
        closeOver: close ? close.over : null, closeUnder: close ? close.under : null, closeCaptured: close ? close.capturedAt : null,
      });
      counts.rows += 1;
    }
  }
  return {rows, counts};
}

function parseArgs(argv = []) {
  const options = {db: null, out: null, competition: null, from: null, to: null,
    maxQuoteAgeHours: DEFAULT_MAX_QUOTE_AGE_HOURS, frozenOnly: false, includeSkips: false,
    assumeImportedAtCapture: false, help: false};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const next = () => {
      const result = argv[index + 1];
      if (result === undefined || result.startsWith('--')) throw new Error(`${value} needs a value`);
      index += 1;
      return result;
    };
    if (value === '--help' || value === '-h') options.help = true;
    else if (value === '--db') options.db = next();
    else if (value === '--out') options.out = next();
    else if (value === '--competition') options.competition = next();
    else if (value === '--from') options.from = next();
    else if (value === '--to') options.to = next();
    else if (value === '--max-quote-age-hours') {
      const hours = Number(next());
      if (!Number.isFinite(hours) || hours <= 0) throw new Error('--max-quote-age-hours must be a positive number');
      options.maxQuoteAgeHours = hours;
    } else if (value === '--frozen-only') options.frozenOnly = true;
    else if (value === '--include-skips') options.includeSkips = true;
    else if (value === '--assume-imported-at-capture') options.assumeImportedAtCapture = true;
    else throw new Error(`Unknown option ${value}`);
  }
  return options;
}

const USAGE = 'Usage: node server/football-stacking-export.js --db PATH [--out FILE] [--competition NAME] '
  + '[--from ISO] [--to ISO] [--max-quote-age-hours 24] [--frozen-only] [--include-skips] '
  + '[--assume-imported-at-capture]\n';

function main(argv = process.argv.slice(2), {stdout = process.stdout, stderr = process.stderr, env = process.env} = {}) {
  let options;
  try { options = parseArgs(argv); } catch (error) { stderr.write(`${error.message}\n${USAGE}`); return 2; }
  if (options.help) { stdout.write(USAGE); return 0; }
  const dbPath = options.db || env.PSL_DB;
  if (!dbPath) { stderr.write(`--db is required\n${USAGE}`); return 2; }
  if (!fs.existsSync(dbPath)) { stderr.write(`No database at ${dbPath}\n`); return 2; }
  // The export only ever creates a new file, so it can never overwrite the database, its journals or a link to them.
  if (options.out && fs.existsSync(options.out)) {
    stderr.write(`--out ${options.out} already exists; choose a new file\n`);
    return 2;
  }
  const db = new DatabaseSync(path.resolve(dbPath), {readOnly: true});
  try {
    const {rows, counts} = exportFootballStackingRows(db, options);
    const text = rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '');
    if (options.out) fs.writeFileSync(options.out, text, {flag: 'wx'});
    else stdout.write(text);
    stderr.write(`${JSON.stringify(counts)}\n`);
    return 0;
  } finally {
    db.close();
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {exportFootballStackingRows, pairsKnownAtCutoff, parseArgs, main, OVER_UNDER_FAMILIES};
