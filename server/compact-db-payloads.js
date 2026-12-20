#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');

const DEFAULT_BATCH_SIZE = 2000;

function compactPayloadObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = {...raw};
  if (out.athlete && typeof out.athlete === 'object' && !Array.isArray(out.athlete)) {
    const a = out.athlete;
    out.athlete = {
      ...(a.id !== undefined ? {id: a.id} : {}),
      ...(a.displayName !== undefined ? {displayName: a.displayName} : {}),
      ...(a.shortName !== undefined ? {shortName: a.shortName} : {}),
      ...(a.position?.abbreviation ? {position: {abbreviation: a.position.abbreviation}} : {}),
    };
  }
  if (out.team && typeof out.team === 'object' && !Array.isArray(out.team)) {
    const t = out.team;
    out.team = {
      ...(t.id !== undefined ? {id: t.id} : {}),
      ...(t.abbreviation !== undefined ? {abbreviation: t.abbreviation} : {}),
      ...(t.displayName !== undefined ? {displayName: t.displayName} : {}),
      ...(t.name !== undefined ? {name: t.name} : {}),
    };
  }
  delete out.links;
  delete out.logos;
  delete out.headshot;
  return out;
}

function compactTablePayloads(db, table, {dryRun = true, batchSize = DEFAULT_BATCH_SIZE} = {}) {
  if (!['player_availability_evidence', 'player_injury_reports'].includes(table)) {
    throw new Error(`unsupported table: ${table}`);
  }
  let lastId = 0;
  let scanned = 0;
  let changed = 0;
  let bytesBefore = 0;
  let bytesAfter = 0;

  const selectStmt = db.prepare(
    `SELECT id, payload_json AS payloadJson FROM ${table} WHERE id > ? ORDER BY id ASC LIMIT ?`,
  );
  const updateStmt = db.prepare(`UPDATE ${table} SET payload_json = ? WHERE id = ? AND payload_json = ?`);

  while (true) {
    const rows = selectStmt.all(lastId, batchSize);
    if (!rows.length) break;
    const updates = [];
    for (const row of rows) {
      lastId = row.id;
      scanned++;
      const original = row.payloadJson;
      if (typeof original !== 'string' || original.length < 400) continue;
      let parsed;
      try { parsed = JSON.parse(original); } catch { continue; }
      const compacted = JSON.stringify(compactPayloadObject(parsed));
      if (compacted.length < original.length) {
        bytesBefore += original.length;
        bytesAfter += compacted.length;
        changed++;
        if (!dryRun) updates.push([compacted, row.id, original]);
      }
    }
    if (!dryRun && updates.length) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [json, id, original] of updates) {
          updateStmt.run(json, id, original);
        }
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    }
  }
  return {
    table,
    dryRun,
    scanned,
    changed,
    bytesBefore,
    bytesAfter,
    savedMb: Math.round(((bytesBefore - bytesAfter) / (1024 * 1024)) * 100) / 100,
  };
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--apply');
  const shouldVacuum = args.includes('--vacuum');
  const dbPath = process.env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const sizeBefore = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const db = openDb(dbPath, {migrate: false});
  try {
    const results = [
      compactTablePayloads(db, 'player_availability_evidence', {dryRun}),
      compactTablePayloads(db, 'player_injury_reports', {dryRun}),
    ];
    if (!dryRun && shouldVacuum) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      db.exec('VACUUM;');
    }
    const sizeAfter = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    process.stdout.write(`${JSON.stringify({
      dryRun,
      vacuumed: !dryRun && shouldVacuum,
      dbSizeBeforeMb: Math.round((sizeBefore / (1024 * 1024)) * 100) / 100,
      dbSizeAfterMb: Math.round((sizeAfter / (1024 * 1024)) * 100) / 100,
      results,
    }, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Compaction failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {compactPayloadObject, compactTablePayloads};
