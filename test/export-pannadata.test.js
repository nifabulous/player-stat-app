'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'export-pannadata-fbref.sh');

// A stand-in duckdb: records each SQL script, writes a partial CSV to the COPY target, and
// fails on request so an interrupted export can be simulated.
function stubDuckdb(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, {recursive: true});
  fs.writeFileSync(path.join(bin, 'duckdb'), `#!/usr/bin/env bash
sql="$(cat)"
printf '%s\\n---\\n' "$sql" >> "$STUB_LOG"
target="$(printf '%s' "$sql" | sed -n "s/^) TO '\\(.*\\)' (HEADER.*$/\\1/p" | sed "s/''/'/g")"
printf 'Player,Min\\n' > "$target"
if [ -n "\${STUB_FAIL_ON:-}" ] && printf '%s' "$target" | grep -q "$STUB_FAIL_ON"; then exit 1; fi
printf 'A,90\\n' >> "$target"
`, {mode: 0o755});
  return bin;
}

function run(dir, env = {}) {
  const bin = stubDuckdb(dir);
  return spawnSync('bash', [SCRIPT, path.join(dir, "source's"), path.join(dir, 'out')], {
    encoding: 'utf8', env: {...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: path.join(dir, 'sql.log'), ...env},
  });
}

test('paths with an apostrophe are quoted safely inside the DuckDB SQL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-panna-'));
  fs.mkdirSync(path.join(dir, "source's"));
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  const log = fs.readFileSync(path.join(dir, 'sql.log'), 'utf8');
  assert.match(log, /FROM '[^\n]*source''s\/summary\.parquet' s/);
  assert.match(log, /FROM '[^\n]*source''s\/metadata\.parquet' m/);
  assert.match(log, /out\/ENG_2025/);
  assert.match(log, /out\/UCL_2018/);
  assert.match(log, /out\/UCL_2025/);
});

test('an interrupted export leaves no complete-looking CSV, so a rerun redoes it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psl-panna-'));
  fs.mkdirSync(path.join(dir, "source's"));
  const failed = run(dir, {STUB_FAIL_ON: 'ENG_2021/ENG_M_1st_passing'});
  assert.notEqual(failed.status, 0);
  const target = path.join(dir, 'out', 'ENG_2021', 'ENG_M_1st_passing_player_advanced_match_stats.csv');
  assert.equal(fs.existsSync(target), false, 'the half-written file must not sit at the final path');
  const rerun = run(dir);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'Player,Min\nA,90\n');
});
