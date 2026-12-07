#!/usr/bin/env node
'use strict';

// Conservative cross-source football identity evidence. The default is report-only; applying a
// merge is an explicit operation because a bad identity merge changes every historical split.

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {significantTokens} = require('./football-normalize');
const {mergePlayers} = require('./football-entities');
const {loadDotEnv} = require('./env');

const SOURCE_PRIORITY = Object.freeze(['fbref', 'transfermarkt', 'flashscore', 'statsbomb']);

function playerSourceRows(db, source) {
  return db.prepare(`SELECT s.entity_id AS playerId, s.source_id AS sourcePlayerId, s.source_name AS sourceName,
      p.display_name AS displayName, p.birth_date AS birthDate
    FROM football_source_ids s JOIN football_players p ON p.id = s.entity_id
    WHERE s.kind = 'player' AND s.source = ?
    ORDER BY s.entity_id`).all(source);
}

function buildEvidenceIndex(db) {
  const index = new Map();
  const rows = db.prepare(`SELECT source, player_id AS playerId, match_id AS matchId, team_id AS teamId,
      minutes, goals, assists, yellow_cards AS yellowCards, red_cards AS redCards
    FROM football_player_lines`).all();
  for (const row of rows) {
    const key = `${row.source}|${row.playerId}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(row);
  }
  return index;
}

function buildPlayerNameIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    for (const token of significantTokens(row.displayName)) {
      if (!index.has(token)) index.set(token, []);
      index.get(token).push(row);
    }
  }
  return index;
}

function candidateRowsForName(index, name) {
  const rows = new Map();
  for (const token of significantTokens(name)) {
    for (const row of index.get(token) || []) rows.set(row.playerId, row);
  }
  return [...rows.values()];
}

function sharedLines(index, fromId, fromSource, intoId, intoSource) {
  const left = index.get(`${fromSource}|${fromId}`) || [];
  const right = index.get(`${intoSource}|${intoId}`) || [];
  const rightByMatchTeam = new Map(right.map(row => [`${row.matchId}|${row.teamId}`, row]));
  return left.flatMap(row => {
    const other = rightByMatchTeam.get(`${row.matchId}|${row.teamId}`);
    return other ? [{matchId: row.matchId, teamId: row.teamId, fromMinutes: row.minutes, intoMinutes: other.minutes,
      fromGoals: row.goals, intoGoals: other.goals, fromAssists: row.assists, intoAssists: other.assists,
      fromYellow: row.yellowCards, intoYellow: other.yellowCards, fromRed: row.redCards, intoRed: other.redCards}] : [];
  });
}

function differs(left, right) {
  return left !== null && left !== undefined && right !== null && right !== undefined && left !== right;
}

function anchoredMatch(row) {
  return Math.abs(Number(row.fromMinutes) - Number(row.intoMinutes)) <= 1 &&
    !differs(row.fromGoals, row.intoGoals) && !differs(row.fromAssists, row.intoAssists) &&
    !differs(row.fromYellow, row.intoYellow) && !differs(row.fromRed, row.intoRed);
}

function contradictoryMatch(row) {
  return Math.abs(Number(row.fromMinutes) - Number(row.intoMinutes)) > 5 || differs(row.fromGoals, row.intoGoals);
}

function uniqueCandidates(candidates) {
  const bestByFrom = new Map();
  for (const candidate of candidates) {
    const current = bestByFrom.get(candidate.fromId);
    if (!current || candidate.evidenceMatches > current.evidenceMatches) bestByFrom.set(candidate.fromId, candidate);
    else if (current.evidenceMatches === candidate.evidenceMatches && current.intoId !== candidate.intoId) bestByFrom.set(candidate.fromId, {...current, ambiguous: true});
  }
  const bestByInto = new Map();
  for (const candidate of bestByFrom.values()) {
    if (candidate.ambiguous) continue;
    const current = bestByInto.get(candidate.intoId);
    if (!current || candidate.evidenceMatches > current.evidenceMatches) bestByInto.set(candidate.intoId, candidate);
    else if (current.evidenceMatches === candidate.evidenceMatches && current.fromId !== candidate.fromId) bestByInto.set(candidate.intoId, {...current, ambiguous: true});
  }
  return [...bestByInto.values()].map(candidate => candidate.ambiguous ? {...candidate, review: 'ambiguous'} : candidate);
}

function birthDateCandidates(db, evidenceIndex = buildEvidenceIndex(db)) {
  const fbref = playerSourceRows(db, 'fbref');
  const transfermarkt = playerSourceRows(db, 'transfermarkt');
  const fbrefByName = buildPlayerNameIndex(fbref);
  const candidates = [];
  for (const left of transfermarkt) {
    for (const right of candidateRowsForName(fbrefByName, left.displayName)) {
      if (!left.birthDate || left.birthDate !== right.birthDate) continue;
      const evidence = sharedLines(evidenceIndex, left.playerId, 'transfermarkt', right.playerId, 'fbref');
      if (!evidence.length) continue;
      candidates.push({fromId: left.playerId, intoId: right.playerId, fromSource: 'transfermarkt', intoSource: 'fbref', confidence: 'birth_date', evidenceMatches: evidence.length,
        names: [left.displayName, right.displayName], sourcePlayerIds: [left.sourcePlayerId, right.sourcePlayerId]});
    }
  }
  return uniqueCandidates(candidates);
}

function anchoredCandidates(db, evidenceIndex = buildEvidenceIndex(db)) {
  const sources = ['transfermarkt', 'fbref'];
  const flashscore = playerSourceRows(db, 'flashscore');
  const targetIndexes = new Map(sources.map(source => [source, buildPlayerNameIndex(playerSourceRows(db, source))]));
  const candidates = [];
  for (const from of flashscore) {
    for (const source of sources) {
      for (const into of candidateRowsForName(targetIndexes.get(source), from.displayName)) {
        if (from.playerId === into.playerId) continue;
        const evidence = sharedLines(evidenceIndex, from.playerId, 'flashscore', into.playerId, source);
        const contradictions = evidence.filter(contradictoryMatch);
        const matching = evidence.filter(anchoredMatch);
        if (matching.length < 2 || contradictions.length) continue;
        candidates.push({fromId: from.playerId, intoId: into.playerId, fromSource: 'flashscore', intoSource: source, confidence: 'anchored', evidenceMatches: matching.length,
          contradictions: contradictions.length, names: [from.displayName, into.displayName], sourcePlayerIds: [from.sourcePlayerId, into.sourcePlayerId]});
      }
    }
  }
  return uniqueCandidates(candidates);
}

function defaultReviewPath() {
  return path.join(__dirname, '..', 'data', 'repairs', `football-identity-review-${new Date().toISOString().slice(0, 10)}.json`);
}

function bridgeFootballIdentities(db, {apply = false, reviewPath = null, now = new Date().toISOString()} = {}) {
  const evidenceIndex = buildEvidenceIndex(db);
  const candidates = uniqueCandidates([...birthDateCandidates(db, evidenceIndex), ...anchoredCandidates(db, evidenceIndex)]);
  const applied = [];
  const failed = [];
  if (apply) {
    for (const candidate of candidates) {
      if (candidate.review) { failed.push({...candidate, reason: candidate.review}); continue; }
      try {
        mergePlayers(db, {fromId: candidate.fromId, intoId: candidate.intoId});
        applied.push(candidate);
      } catch (error) {
        failed.push({...candidate, reason: error.message});
      }
    }
  }
  let outputPath = null;
  if (reviewPath) {
    outputPath = reviewPath;
    fs.mkdirSync(path.dirname(outputPath), {recursive: true});
    fs.writeFileSync(outputPath, `${JSON.stringify({generatedAt: now, candidates, failed}, null, 2)}\n`);
  }
  return {apply, candidates, applied: applied.length, failed, reviewPath: outputPath};
}

function parseArgs(argv = []) {
  const options = {apply: false, reviewPath: defaultReviewPath()};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--review-path') options.reviewPath = path.resolve(argv[++index] || '');
    else if (arg.startsWith('--review-path=')) options.reviewPath = path.resolve(arg.slice(14));
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  return options;
}

function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const options = parseArgs(argv);
  if (options.help) { log('Usage: npm run bridge-football-identities -- [--apply] [--review-path file]'); return {help: true}; }
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try {
    const report = bridgeFootballIdentities(db, options);
    log(JSON.stringify({database, apply: report.apply, candidates: report.candidates.length, applied: report.applied, failed: report.failed.length, reviewPath: report.reviewPath}));
    return report;
  }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  try { main(); } catch (error) { console.error(`football identity bridge failed: ${error.message}`); process.exitCode = 1; }
}

module.exports = {SOURCE_PRIORITY, parseArgs, buildEvidenceIndex, buildPlayerNameIndex, candidateRowsForName, bridgeFootballIdentities, birthDateCandidates, anchoredCandidates};
