#!/usr/bin/env node
'use strict';

// Compares SportyBet over/under 2.5 goals prices with Betfair Exchange prices published by football-data.co.uk.
// It answers the question registered in server/football/sharp-price-test.json: when a SportyBet price beats the
// Betfair price known at that moment, is it still better than Betfair's closing price? The database is opened
// read-only. Downloaded files are kept, one folder per run, so every report can be traced to its inputs.

const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {parseFootballDataCsv} = require('./import-football-data');
const {normalizeText} = require('./football-normalize');
const {fetchWithTimeout} = require('./providers/fetch-utils');

const REGISTRATION = require('./football/sharp-price-test.json');
// The shared fetch helper refuses redirects, and www.football-data.co.uk redirects here.
const BASE_URL = 'https://football-data.co.uk/mmz4281';
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const REQUIRED_COLUMNS = Object.freeze(['Date', 'HomeTeam', 'AwayTeam', 'FTHG', 'FTAG',
  ...REGISTRATION.referencePreClose, ...REGISTRATION.referenceClose]);

// football-data.co.uk division codes for the competitions it publishes Betfair Exchange prices for.
const COMPETITION_CODES = Object.freeze({
  E0: 'premier-league', E1: 'efl-championship', SC0: 'scottish-premiership', SP1: 'la-liga', SP2: 'la-liga-2',
  D1: 'bundesliga', D2: '2-bundesliga', I1: 'serie-a', I2: 'serie-b', F1: 'ligue-1', F2: 'ligue-2',
  N1: 'eredivisie', P1: 'primeira-liga', T1: 'turkish-super-lig', B1: 'belgian-pro-league', G1: 'greek-super-league',
});

// football-data.co.uk shortens some club names. Each entry rewrites its short form before names are compared.
const SHORT_NAMES = new Map([
  ['man united', 'manchester united'], ['man city', 'manchester city'], ['nott m forest', 'nottingham forest'],
  ['ath madrid', 'atletico madrid'], ['ath bilbao', 'athletic bilbao'], ['sociedad', 'real sociedad'],
  ['espanol', 'espanyol'], ['m gladbach', 'monchengladbach'], ['ein frankfurt', 'eintracht frankfurt'],
  ['sp lisbon', 'sporting'], ['buyuksehyr', 'basaksehir'], ['for sittard', 'fortuna sittard'],
]);
const NAME_NOISE = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'club', 'cd', 'ud', 'sd', 'fk', 'sk', 'bk', 'the', 'de',
  'real', 'sv', 'vfl', 'vfb', 'tsg', 'rcd', 'us', 'as', 'ssc', 'calcio', 'kv', 'krc', 'kaa', 'rsc', 'royal']);

const USAGE = `Usage: node server/football-sharp-benchmark.js [--db PATH] [--dir PATH | --download-dir PATH]
         [--report-dir PATH] [--season YYZZ] [--now ISO] [--json]

  --dir PATH           read football-data.co.uk CSV files already on disk, named by division code (E0.csv)
  --download-dir PATH  download the current season's files into a new dated folder here (default data/football-data/betfair)
  --report-dir PATH    write the report into a new file here (default data/football-sharp)
  --season YYZZ        football-data.co.uk season folder, such as 2627 (default: the season of --now)
  --now ISO            the run's reference time (default: now)
  --json               print the full report instead of a summary
`;

function parseArgs(argv = []) {
  const options = {db: null, dir: null, downloadDir: null, reportDir: null, season: null, now: null, json: false};
  const value = (arg, index) => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
    return next;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--db') options.db = value(arg, index++);
    else if (arg === '--dir') options.dir = value(arg, index++);
    else if (arg === '--download-dir') options.downloadDir = value(arg, index++);
    else if (arg === '--report-dir') options.reportDir = value(arg, index++);
    else if (arg === '--season') options.season = value(arg, index++);
    else if (arg === '--now') options.now = value(arg, index++);
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  if (options.dir && options.downloadDir) throw new Error('use --dir or --download-dir, not both');
  if (options.season !== null && !/^\d{4}$/.test(options.season)) throw new Error('--season must look like 2627');
  if (options.season !== null && (Number(options.season.slice(0, 2)) + 1) % 100 !== Number(options.season.slice(2))) {
    throw new Error('--season must name consecutive years, such as 2627');
  }
  if (options.now !== null && !Number.isFinite(Date.parse(options.now))) throw new Error('--now must be an ISO time');
  return options;
}

function seasonCode(nowIso) {
  const now = new Date(nowIso);
  const start = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const two = year => String(year % 100).padStart(2, '0');
  return `${two(start)}${two(start + 1)}`;
}

function price(value) {
  const number = Number(String(value ?? '').trim());
  return Number.isFinite(number) && number > 1 ? number : null;
}

function pair(row, [overKey, underKey]) {
  const over = price(row[overKey]);
  const under = price(row[underKey]);
  return over && under ? {over, under} : null;
}

function isoDateFromUk(value) {
  const match = String(value ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!match) return null;
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
  const iso = `${year}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

function goals(row) {
  const home = String(row.FTHG ?? '').trim();
  const away = String(row.FTAG ?? '').trim();
  if (!/^\d+$/.test(home) || !/^\d+$/.test(away)) return null;
  return Number(home) + Number(away);
}

// Reads one division's file into reference rows. Rows without a date or team names are dropped.
function referenceRows(text, competitionId) {
  return parseFootballDataCsv(text).map(row => ({
    competitionId,
    date: isoDateFromUk(row.Date),
    home: row.HomeTeam,
    away: row.AwayTeam,
    goals: goals(row),
    preClose: pair(row, REGISTRATION.referencePreClose),
    close: pair(row, REGISTRATION.referenceClose),
  })).filter(row => row.date && row.home && row.away);
}

function checkColumns(text, code) {
  // football-data.co.uk headers are plain comma-separated names with no quoting.
  const header = String(text).replace(/^\uFEFF/, '').split(/\r?\n/)[0].split(',').map(item => item.trim());
  const missing = REQUIRED_COLUMNS.filter(column => !header.includes(column));
  if (missing.length) throw new Error(`${code}.csv is missing columns ${missing.join(', ')}`);
}

function loadReferenceDir(dir) {
  if (!fs.existsSync(dir)) throw new Error(`no football-data directory at ${dir}`);
  const rows = [];
  const files = [];
  for (const [code, competitionId] of Object.entries(COMPETITION_CODES)) {
    const file = path.join(dir, `${code}.csv`);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    checkColumns(text, code);
    rows.push(...referenceRows(text, competitionId));
    files.push(code);
  }
  if (!files.length) throw new Error(`no football-data division files in ${dir}`);
  return {rows, files};
}

// Downloads every division file into a new folder named after the run time. A file that fails to download or lacks
// the Betfair columns stops the run, so a report never silently covers fewer leagues than it claims.
async function downloadReference({fetchImpl = globalThis.fetch, downloadDir, season, nowIso}) {
  const folder = path.join(downloadDir, `${season}-${nowIso.replace(/[:.]/g, '-')}`);
  fs.mkdirSync(downloadDir, {recursive: true});
  fs.mkdirSync(folder);
  for (const code of Object.keys(COMPETITION_CODES)) {
    const url = `${BASE_URL}/${season}/${code}.csv`;
    let response;
    try {
      response = await fetchWithTimeout(fetchImpl, url, {headers: {'user-agent': 'player-stat-research/1.0'}});
    } catch (error) {
      throw new Error(`${url} could not be fetched: ${error.cause?.message || error.message}`);
    }
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new Error(`${url} is larger than ${MAX_FILE_BYTES} bytes`);
    checkColumns(text, code);
    fs.writeFileSync(path.join(folder, `${code}.csv`), text, {flag: 'wx'});
  }
  return folder;
}

function nameTokens(name) {
  let text = normalizeText(name);
  text = SHORT_NAMES.get(text) || text;
  return text.split(' ').filter(token => token && !NAME_NOISE.has(token) && !/^\d+$/.test(token));
}

// 1 when the names agree after normalization, 0.75 when they share a word (or one word starts another of at least
// four letters), otherwise 0.
function teamScore(left, right) {
  const a = nameTokens(left);
  const b = nameTokens(right);
  if (!a.length || !b.length) return 0;
  if (a.join(' ') === b.join(' ')) return 1;
  const close = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
  return a.some(x => b.some(y => close(x, y))) ? 0.75 : 0;
}

function dayDistance(left, right) {
  return Math.abs(Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) / 86400000;
}

// Pairs each match with the one reference row of its competition within a day of kickoff that names both teams best.
// A row must match at least one team exactly or both teams partly, and a tie or a row claimed by two matches leaves
// the matches unpaired.
function pairMatches(matches, rows) {
  const byCompetition = new Map();
  for (const row of rows) {
    if (!byCompetition.has(row.competitionId)) byCompetition.set(row.competitionId, []);
    byCompetition.get(row.competitionId).push(row);
  }
  const choice = new Map();
  for (const match of matches) {
    const kickoffDate = match.kickoff.slice(0, 10);
    const scored = (byCompetition.get(match.competitionId) || [])
      .filter(row => dayDistance(row.date, kickoffDate) <= 1)
      .map(row => ({row, home: teamScore(match.home, row.home), away: teamScore(match.away, row.away)}))
      .map(item => ({...item, score: item.home + item.away}))
      .filter(item => item.score >= 1.5 || Math.max(item.home, item.away) === 1)
      .sort((a, b) => b.score - a.score);
    if (scored.length && (scored.length === 1 || scored[0].score > scored[1].score)) choice.set(match.id, scored[0].row);
  }
  const claims = new Map();
  for (const row of choice.values()) claims.set(row, (claims.get(row) || 0) + 1);
  const paired = [];
  let ambiguous = 0;
  for (const match of matches) {
    const row = choice.get(match.id);
    if (!row) continue;
    if (claims.get(row) > 1) { ambiguous += 1; continue; }
    paired.push({match, row});
  }
  return {paired, ambiguous};
}

// football-data.co.uk collects pre-closing prices on Friday afternoons for weekend games and Tuesday afternoons for
// midweek games. The cutoff is 18:00 UTC on the latest Tuesday or Friday on or before the kickoff date, which is at or
// after the end of a UK afternoon in both winter and summer time.
function collectionCutoff(kickoffIso) {
  const day = new Date(`${kickoffIso.slice(0, 10)}T18:00:00.000Z`);
  while (day.getUTCDay() !== 2 && day.getUTCDay() !== 5) day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString();
}

// Power de-vig: the exponent k with (1/over)^k + (1/under)^k = 1; returns the fair probability of over.
function powerFairOver({over, under}) {
  let low = 0.2;
  let high = 5;
  for (let step = 0; step < 100; step += 1) {
    const k = (low + high) / 2;
    if ((1 / over) ** k + (1 / under) ** k > 1) low = k;
    else high = k;
  }
  const k = (low + high) / 2;
  return (1 / over) ** k;
}

function sportyBetMatches(db) {
  const rows = db.prepare(`SELECT m.id AS id, s.competition_id AS competitionId, m.kickoff_time AS kickoff,
      home.name AS home, away.name AS away, o.price_over AS over, o.price_under AS under, o.captured_at AS capturedAt
    FROM football_match_odds o
      JOIN football_matches m ON m.id = o.match_id
      JOIN football_seasons s ON s.id = m.season_id
      JOIN football_teams home ON home.id = m.home_team_id
      JOIN football_teams away ON away.id = m.away_team_id
    WHERE o.source = ? AND o.bookmaker = ? AND o.market = ? AND o.line = ?
      AND m.kickoff_time IS NOT NULL AND o.captured_at IS NOT NULL
    ORDER BY m.id, o.captured_at`).all(REGISTRATION.bookmaker, REGISTRATION.bookmaker, REGISTRATION.market, REGISTRATION.line);
  const matches = new Map();
  for (const row of rows) {
    const kickoffMs = Date.parse(row.kickoff);
    const capturedMs = Date.parse(row.capturedAt);
    if (!Number.isFinite(kickoffMs) || !Number.isFinite(capturedMs) || capturedMs >= kickoffMs) continue;
    if (!(price(row.over) && price(row.under))) continue;
    if (!matches.has(row.id)) {
      matches.set(row.id, {id: row.id, competitionId: row.competitionId, kickoff: new Date(kickoffMs).toISOString(),
        home: row.home, away: row.away, captures: []});
    }
    matches.get(row.id).captures.push({over: row.over, under: row.under, capturedAt: new Date(capturedMs).toISOString()});
  }
  for (const match of matches.values()) match.captures.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
  return [...matches.values()];
}

// The registered bet for one paired match, or the reason there is none.
function betFor({match, row}, threshold = 0) {
  if (!row.preClose || !row.close) return {skip: 'no-betfair-prices'};
  const cutoff = collectionCutoff(match.kickoff);
  if (match.kickoff <= cutoff) return {skip: 'kickoff-before-cutoff'};
  const usable = match.captures.filter(capture => capture.capturedAt >= cutoff);
  if (!usable.length) return {skip: 'no-capture-after-cutoff'};
  const preOver = powerFairOver(row.preClose);
  const closeOver = powerFairOver(row.close);
  for (const capture of usable) {
    const sides = [
      {side: 'over', price: capture.over, pre: preOver, close: closeOver, won: row.goals === null ? null : row.goals > REGISTRATION.line},
      {side: 'under', price: capture.under, pre: 1 - preOver, close: 1 - closeOver, won: row.goals === null ? null : row.goals < REGISTRATION.line},
    ].map(side => ({...side, edge: side.price * side.pre - 1})).filter(side => side.edge > threshold)
      .sort((a, b) => b.edge - a.edge);
    if (sides.length) {
      const best = sides[0];
      return {bet: {matchId: match.id, competitionId: match.competitionId, kickoff: match.kickoff, day: match.kickoff.slice(0, 10),
        capturedAt: capture.capturedAt, side: best.side, price: best.price, edgeAtBet: best.edge,
        closingValue: best.price * best.close - 1, won: best.won}};
    }
  }
  return {skip: 'no-value-at-betfair-price'};
}

// Mean with a standard error clustered by day and the small-sample factor G/(G-1).
function clusteredMean(values, days) {
  const n = values.length;
  if (!n) return {mean: null, se: null, lower95: null};
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const sums = new Map();
  values.forEach((value, index) => sums.set(days[index], (sums.get(days[index]) || 0) + value - mean));
  const groups = sums.size;
  if (groups < 2) return {mean, se: null, lower95: null};
  const variance = [...sums.values()].reduce((sum, value) => sum + value * value, 0) / (n * n) * (groups / (groups - 1));
  const se = Math.sqrt(variance);
  return {mean, se, lower95: mean - 1.96 * se};
}

function summarize(bets, {test = false} = {}) {
  const days = new Set(bets.map(bet => bet.day));
  const {mean, se, lower95} = clusteredMean(bets.map(bet => bet.closingValue), bets.map(bet => bet.day));
  const settled = bets.filter(bet => bet.won !== null);
  const profit = settled.reduce((sum, bet) => sum + (bet.won ? bet.price - 1 : -1), 0);
  const result = {bets: bets.length, days: days.size, meanClosingValue: mean, standardError: se, lower95,
    settledBets: settled.length, realisedReturn: settled.length ? profit / settled.length : null};
  if (test) {
    result.status = bets.length < REGISTRATION.minBets || days.size < REGISTRATION.minDays ? 'too-few-bets'
      : lower95 !== null && lower95 > 0 ? 'review' : 'not-demonstrated';
  }
  return result;
}

function count(items, key) {
  const counts = {};
  for (const item of items) counts[item[key]] = (counts[item[key]] || 0) + 1;
  return counts;
}

function buildReport({matches, rows, files, nowIso}) {
  const coveredIds = new Set(Object.values(COMPETITION_CODES));
  const covered = matches.filter(match => coveredIds.has(match.competitionId));
  const {paired, ambiguous} = pairMatches(covered, rows);
  const pairedIds = new Set(paired.map(item => item.match.id));
  const outcomes = paired.map(item => betFor(item));
  const bets = outcomes.filter(outcome => outcome.bet).map(outcome => outcome.bet);
  const evaluateFrom = new Date(REGISTRATION.evaluateFrom).toISOString();
  const confirmatory = bets.filter(bet => bet.kickoff >= evaluateFrom);
  const earlier = bets.filter(bet => bet.kickoff < evaluateFrom);
  const allPrices = paired.filter(item => item.row.close).flatMap(({match, row}) => {
    const closeOver = powerFairOver(row.close);
    return match.captures.flatMap(capture => [capture.over * closeOver - 1, capture.under * (1 - closeOver) - 1]
      .map(value => ({value, day: match.kickoff.slice(0, 10)})));
  });
  const thresholds = {};
  for (const threshold of [0.02, 0.05]) {
    const chosen = paired.map(item => betFor(item, threshold)).filter(outcome => outcome.bet).map(outcome => outcome.bet);
    thresholds[`edgeAbove${threshold}`] = summarize(chosen.filter(bet => bet.kickoff >= evaluateFrom));
  }
  return {
    generatedAt: nowIso,
    registration: {registeredAt: REGISTRATION.registeredAt, evaluateFrom: REGISTRATION.evaluateFrom,
      minBets: REGISTRATION.minBets, minDays: REGISTRATION.minDays},
    files,
    coverage: {
      sportyBetMatches: matches.length,
      inCoveredCompetitions: covered.length,
      paired: paired.length,
      ambiguous,
      unpaired: covered.filter(match => !pairedIds.has(match.id))
        .map(match => ({kickoff: match.kickoff, competitionId: match.competitionId, home: match.home, away: match.away})),
      skipped: count(outcomes.filter(outcome => outcome.skip), 'skip'),
    },
    primary: summarize(confirmatory, {test: true}),
    exploratory: {
      beforeEvaluateFrom: summarize(earlier),
      thresholds,
      byCompetition: Object.fromEntries([...new Set(confirmatory.map(bet => bet.competitionId))].sort()
        .map(id => [id, summarize(confirmatory.filter(bet => bet.competitionId === id))])),
      everySportyBetPrice: {prices: allPrices.length,
        ...clusteredMean(allPrices.map(item => item.value), allPrices.map(item => item.day))},
    },
    bets: confirmatory,
  };
}

function percent(value) {
  return value === null || value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function summaryText(report, reportFile) {
  const p = report.primary;
  const e = report.exploratory.beforeEvaluateFrom;
  const c = report.coverage;
  return [
    `Betfair benchmark for SportyBet over/under 2.5 (counting from ${report.registration.evaluateFrom})`,
    `  status: ${p.status} | bets ${p.bets} on ${p.days} days (needs ${report.registration.minBets} on ${report.registration.minDays})`,
    `  mean closing value ${percent(p.meanClosingValue)}, 95% lower bound ${percent(p.lower95)}, realised return ${percent(p.realisedReturn)} on ${p.settledBets} settled`,
    `  before the start date (exploratory): ${e.bets} bets, mean closing value ${percent(e.meanClosingValue)}, realised ${percent(e.realisedReturn)}`,
    `  every SportyBet price against Betfair close: ${percent(report.exploratory.everySportyBetPrice.mean)} over ${report.exploratory.everySportyBetPrice.prices} prices`,
    `  coverage: ${c.paired} of ${c.inCoveredCompetitions} matches in covered leagues paired, ${c.unpaired.length} unpaired, ${c.ambiguous} ambiguous`,
    reportFile ? `  report: ${reportFile}` : null,
  ].filter(Boolean).join('\n') + '\n';
}

async function main(argv = process.argv.slice(2), {env = process.env, stdout = process.stdout, stderr = process.stderr,
  fetchImpl = globalThis.fetch, root = path.join(__dirname, '..')} = {}) {
  let options;
  try { options = parseArgs(argv); } catch (error) { stderr.write(`${error.message}\n${USAGE}`); return 2; }
  if (options.help) { stdout.write(USAGE); return 0; }
  const dbPath = options.db || env.PSL_DB || path.join(root, 'data', 'app.db');
  if (!fs.existsSync(dbPath)) { stderr.write(`No database at ${dbPath}\n`); return 2; }
  const nowIso = new Date(options.now || Date.now()).toISOString();
  try {
    const dir = options.dir ? path.resolve(options.dir) : await downloadReference({fetchImpl, nowIso,
      downloadDir: path.resolve(options.downloadDir || path.join(root, 'data', 'football-data', 'betfair')),
      season: options.season || seasonCode(nowIso)});
    const {rows, files} = loadReferenceDir(dir);
    const db = new DatabaseSync(path.resolve(dbPath), {readOnly: true});
    let matches;
    try { matches = sportyBetMatches(db); } finally { db.close(); }
    const report = buildReport({matches, rows, files: {dir, divisions: files}, nowIso});
    const reportDir = path.resolve(options.reportDir || path.join(root, 'data', 'football-sharp'));
    fs.mkdirSync(reportDir, {recursive: true});
    const reportFile = path.join(reportDir, `report-${nowIso.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, {flag: 'wx'});
    stdout.write(options.json ? `${JSON.stringify(report, null, 2)}\n` : summaryText(report, reportFile));
    return 0;
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (require.main === module) main().then(code => { process.exitCode = code; });

module.exports = {COMPETITION_CODES, parseArgs, seasonCode, isoDateFromUk, referenceRows, loadReferenceDir,
  downloadReference, teamScore, pairMatches, collectionCutoff, powerFairOver, sportyBetMatches, betFor,
  clusteredMean, buildReport, summaryText, main};
