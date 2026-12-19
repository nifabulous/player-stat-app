'use strict';

/**
 * Runs the football calibration benchmark in one step: exports stored forecasts and paired quotes from a read-only
 * database (server/football-stacking-export.js), then evaluates every compatible group with
 * ml/football_calibration_benchmark.py against the pre-registered primary test in ml/football_primary_test.json.
 *
 *   node server/run-football-calibration-benchmark.js --db data/app.db --out report.json --markdown report.md
 *
 * Export options pass through: --assume-imported-at-capture (needed until the imported_at draft is applied),
 * --frozen-only, --max-quote-age-hours, --from, --to. --keep-export FILE also keeps the exported rows. Every output
 * must be a new file. Nothing is written to the database and no production weight changes.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {exportFootballStackingRows} = require('./football-stacking-export');

const BENCHMARK_SCRIPT = path.join(__dirname, '..', 'ml', 'football_calibration_benchmark.py');

const USAGE = 'Usage: node server/run-football-calibration-benchmark.js --db PATH --out FILE [--markdown FILE] '
  + '[--keep-export FILE] [--python python3] [--assume-imported-at-capture] [--frozen-only] '
  + '[--max-quote-age-hours 24] [--from ISO] [--to ISO]\n';

function parseArgs(argv = []) {
  const options = {db: null, out: null, markdown: null, keepExport: null, python: 'python3', from: null, to: null,
    maxQuoteAgeHours: 24, frozenOnly: false, assumeImportedAtCapture: false, help: false};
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
    else if (value === '--markdown') options.markdown = next();
    else if (value === '--keep-export') options.keepExport = next();
    else if (value === '--python') options.python = next();
    else if (value === '--from') options.from = next();
    else if (value === '--to') options.to = next();
    else if (value === '--max-quote-age-hours') {
      const hours = Number(next());
      if (!Number.isFinite(hours) || hours <= 0) throw new Error('--max-quote-age-hours must be a positive number');
      options.maxQuoteAgeHours = hours;
    } else if (value === '--frozen-only') options.frozenOnly = true;
    else if (value === '--assume-imported-at-capture') options.assumeImportedAtCapture = true;
    else throw new Error(`Unknown option ${value}`);
  }
  return options;
}

function main(argv = process.argv.slice(2), {stdout = process.stdout, stderr = process.stderr, env = process.env} = {}) {
  let options;
  try { options = parseArgs(argv); } catch (error) { stderr.write(`${error.message}\n${USAGE}`); return 2; }
  if (options.help) { stdout.write(USAGE); return 0; }
  const dbPath = options.db || env.PSL_DB;
  if (!dbPath || !options.out) { stderr.write(`--db and --out are required\n${USAGE}`); return 2; }
  if (!fs.existsSync(dbPath)) { stderr.write(`No database at ${dbPath}\n`); return 2; }
  // Outputs are always new files, so a run can never overwrite the database or an earlier report.
  for (const target of [options.out, options.markdown, options.keepExport].filter(Boolean)) {
    if (fs.existsSync(target)) { stderr.write(`${target} already exists; choose a new file\n`); return 2; }
  }

  const db = new DatabaseSync(path.resolve(dbPath), {readOnly: true});
  let exported;
  try {
    exported = exportFootballStackingRows(db, {from: options.from, to: options.to, maxQuoteAgeHours: options.maxQuoteAgeHours,
      frozenOnly: options.frozenOnly, assumeImportedAtCapture: options.assumeImportedAtCapture, includeSkips: true});
  } finally {
    db.close();
  }
  stderr.write(`${JSON.stringify({export: exported.counts})}\n`);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'football-benchmark-'));
  try {
    const input = options.keepExport || path.join(scratch, 'rows.jsonl');
    fs.writeFileSync(input, exported.rows.map(row => JSON.stringify(row)).join('\n') + (exported.rows.length ? '\n' : ''), {flag: 'wx'});
    const args = [BENCHMARK_SCRIPT, '--input', input, '--out', options.out,
      ...(options.markdown ? ['--markdown', options.markdown] : [])];
    const run = spawnSync(options.python, args, {encoding: 'utf8'});
    if (run.error) { stderr.write(`Could not run ${options.python}: ${run.error.message}\n`); return 1; }
    if (run.stderr) stderr.write(run.stderr);
    return run.status ?? 1;
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}

if (require.main === module) process.exitCode = main();

module.exports = {parseArgs, main};
