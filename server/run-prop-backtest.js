#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {loadDotEnv} = require('./env');
const {runPropBacktest} = require('./prop-screen');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const out = {};
  const text = {'--provider': 'provider', '--season': 'season', '--side': 'side', '--run': 'runId', '--db': 'db',
    '--from': 'from', '--to': 'to', '--lines-as-of': 'linesAsOf', '--quotes': 'quotes'};
  const numbers = {'--per-game': 'perGame', '--lead-minutes': 'leadMinutes', '--max-age-hours': 'maxAgeHours'};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') out.json = true;
    else if (arg === '--picks') out.showPicks = true;
    else if (arg === '--include-late-imports') out.lateImports = true;
    else if (text[arg]) {
      const value = argv[++index];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      out[text[arg]] = value;
    }
    else if (numbers[arg]) {
      const value = Number(argv[++index]);
      if (!Number.isFinite(value) || value < 0 || (arg === '--per-game' && !(Number.isInteger(value) && value > 0))) {
        throw new Error(`${arg} must be a positive number`);
      }
      out[numbers[arg]] = value;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.side !== undefined && !['over', 'under'].includes(out.side)) throw new Error('--side must be over or under');
  if (out.quotes !== undefined && !['standalone', 'not-standalone'].includes(out.quotes)) {
    throw new Error('--quotes must be standalone or not-standalone');
  }
  for (const [flag, key] of [['--from', 'from'], ['--to', 'to'], ['--lines-as-of', 'linesAsOf']]) {
    if (out[key] !== undefined && !Number.isFinite(Date.parse(out[key]))) throw new Error(`${flag} must be an ISO timestamp`);
  }
  return out;
}

const percent = value => value === null ? '  n/a' : `${(value * 100).toFixed(1)}%`;

function line(label, item) {
  const range = item.settled ? `${percent(item.interval[0])} to ${percent(item.interval[1])}` : '';
  return `${label.padEnd(30)} n=${String(item.settled).padStart(5)}  wins=${String(item.wins).padStart(5)}  `
    + `hit=${percent(item.hitRate).padStart(6)}  roi=${percent(item.roi).padStart(7)}  ${range}`;
}

function formatReport(result, {showPicks = false} = {}) {
  const {options, summary} = result;
  const out = [`${options.provider} ${options.side}s, ${options.perGame} per game, ${options.leadMinutes} min before tip, ${result.games} games`,
    options.quotes === 'standalone' ? 'quotes: verified standalone' : 'quotes: SGM or unspecified, not verified standalone'];
  if (result.lateRows) {
    out.push(`left out ${result.lateRows} prices stored after the decision time (--include-late-imports admits them)`);
  }
  if (showPicks) {
    for (const pick of result.picks) {
      out.push(`${pick.scheduledAt.slice(0, 10)} ${pick.tier} ${pick.name} ${pick.market} ${pick.side} ${pick.line} @${pick.odds}`
        + ` actual=${pick.actualValue ?? 'n/a'} ${pick.status}`);
    }
  }
  out.push('', line('picks', summary.picks), `expected wins from own probability: ${summary.picks.expectedWins}`,
    `pushes: ${summary.picks.pushes}, voids: ${summary.picks.voids}, without a box score: ${summary.picks.unsettled}`);
  for (const [tier, item] of Object.entries(summary.tiers)) out.push(line(`picks tier ${tier}`, item));
  out.push('', line('every screened line', summary.everyLine), line('strict tier A pool', summary.strictPool));
  for (const [title, key] of [['prior hits of last 10', 'byHits'], ['model minus market', 'byModelGap'], ['market probability', 'byMarketProbability']]) {
    out.push('', `by ${title}`);
    for (const item of summary[key]) out.push(line(`  ${item.from} to under ${item.to}`, item));
  }
  out.push('', 'picks by slate');
  for (const item of summary.bySlate) out.push(line(`  ${item.slate}`, item));
  return out.join('\n');
}

function main() {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  const args = parseArgs(process.argv.slice(2));
  // Read only: a backtest must never migrate or write the live database.
  const db = new DatabaseSync(args.db || process.env.PSL_DB || DEFAULT_DB, {readOnly: true});
  try {
    const result = runPropBacktest(db, args);
    if (args.json) console.log(JSON.stringify({options: result.options, lateRows: result.lateRows, games: result.games,
      summary: result.summary, picks: result.picks}));
    else console.log(formatReport(result, args));
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = {parseArgs, formatReport};
