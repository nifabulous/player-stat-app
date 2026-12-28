'use strict';

// One-off cleanup of injury records saved many times over: research-agent copies of earlier history, unchanged import
// rows, and the news feed stored with each athlete. Dry run unless --apply. Stop the server and back up first.

const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {pruneRepeatedAvailability} = require('../server/availability-repeats');
const {compactTablePayloads} = require('../server/compact-db-payloads');

// A research run keeps the newest record per player and whatever a finding cites.
const COPIES = `WITH cited AS (SELECT j.value AS id FROM agent_findings f, json_each(f.evidence_ids_json) j WHERE j.value IS NOT NULL),
  ranked AS (SELECT e.id, ROW_NUMBER() OVER (PARTITION BY e.agent_run_id, e.game_id, e.player_id ORDER BY e.observed_at DESC, e.id DESC) AS position
    FROM agent_evidence e JOIN agent_runs r ON r.id = e.agent_run_id WHERE r.agent_name = 'nba-research')
  SELECT id FROM ranked WHERE position > 1 AND id NOT IN (SELECT id FROM cited)`;

function pruneCopiedEvidence(db, {apply = false} = {}) {
  const removable = Number(db.prepare(`SELECT COUNT(*) AS n FROM (${COPIES})`).get().n);
  const removed = apply && removable ? Number(db.prepare(`DELETE FROM agent_evidence WHERE id IN (${COPIES})`).run().changes) : 0;
  return {removable, removed};
}

function parseArgs(argv = []) {
  const out = {apply: false, vacuum: true, dbPath: null};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') out.apply = false;
    else if (arg === '--apply') out.apply = true;
    else if (arg === '--no-vacuum') out.vacuum = false;
    else if (arg === '--db' && argv[index + 1]) out.dbPath = path.resolve(argv[++index]);
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!out.dbPath) throw new Error('--db is required');
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const sizeBefore = fs.statSync(args.dbPath).size;
  const db = new DatabaseSync(args.dbPath, {readOnly: !args.apply});
  let result;
  try {
    if (args.apply) db.exec('PRAGMA busy_timeout = 10000;');
    const evidence = pruneCopiedEvidence(db, {apply: args.apply});
    const availability = pruneRepeatedAvailability(db, {apply: args.apply});
    const payloads = ['player_availability_evidence', 'player_injury_reports']
      .map(table => compactTablePayloads(db, table, {dryRun: !args.apply}));
    if (args.apply && args.vacuum) db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
    result = {dryRun: !args.apply, dbPath: args.dbPath, evidence, availability, payloads};
  } finally {
    db.close();
  }
  result.sizeBeforeBytes = sizeBefore;
  result.sizeAfterBytes = fs.statSync(args.dbPath).size;
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result;
}

if (require.main === module) {
  try { main(); } catch (error) {
    console.error(`Injury record cleanup failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = {main, parseArgs, pruneCopiedEvidence};
