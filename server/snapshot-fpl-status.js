#!/usr/bin/env node
'use strict';

// Snapshot the public Fantasy Premier League bootstrap feed. This importer is deliberately
// conservative: a player is linked only when the name (and, when available, team context)
// identifies one existing canonical football player. Unresolved rows remain in the status table
// with a NULL player_id and are written to an explicit review file.

const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {transaction} = require('./football-import');
const {normalizeSeason, competitionId: lookupCompetitionId, sameTokenSet, teamKey} = require('./football-normalize');
const {resolve, mapSourceId} = require('./football-entities');
const {loadDotEnv} = require('./env');

const SOURCE = 'fpl';
const DEFAULT_URL = 'https://fantasy.premierleague.com/api/bootstrap-static/';
const STATUS_LABELS = Object.freeze({a: 'available', d: 'doubtful', i: 'injured', s: 'suspended', u: 'unavailable', n: 'unavailable'});

function defaultSeasonLabel(date = new Date()) {
  const year = date.getUTCFullYear();
  return date.getUTCMonth() >= 6 ? `${year}/${String((year + 1) % 100).padStart(2, '0')}` : `${year - 1}/${String(year % 100).padStart(2, '0')}`;
}

function parseArgs(argv = []) {
  const options = {season: defaultSeasonLabel(), url: DEFAULT_URL, capturedAt: new Date().toISOString(), reviewPath: null, dryRun: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--season') options.season = argv[++index] || '';
    else if (arg.startsWith('--season=')) options.season = arg.slice(9);
    else if (arg === '--url') options.url = argv[++index] || '';
    else if (arg.startsWith('--url=')) options.url = arg.slice(6);
    else if (arg === '--captured-at') options.capturedAt = argv[++index] || '';
    else if (arg.startsWith('--captured-at=')) options.capturedAt = arg.slice(14);
    else if (arg === '--review-path') options.reviewPath = path.resolve(argv[++index] || '');
    else if (arg.startsWith('--review-path=')) options.reviewPath = path.resolve(arg.slice(14));
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') return {help: true};
    else throw new Error(`unknown option "${arg}"`);
  }
  return options;
}

function chance(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null;
}

function statusLabel(value) {
  return STATUS_LABELS[String(value || '').toLowerCase()] || (value ? String(value) : 'unknown');
}

function parseFplPayload(payload) {
  if (!payload || !Array.isArray(payload.elements) || !Array.isArray(payload.teams)) throw new Error('FPL payload must contain elements and teams arrays');
  const teams = new Map(payload.teams.map(team => [String(team.id), String(team.name || '').trim()]));
  return payload.elements.map(element => {
    const first = String(element.first_name || '').trim();
    const second = String(element.second_name || '').trim();
    const name = [first, second].filter(Boolean).join(' ').trim();
    if (!element.id || !name || !element.team) throw new Error('FPL player row is missing id, name, or team');
    return {
      sourcePlayerId: String(element.id), name, teamSourceId: String(element.team), teamName: teams.get(String(element.team)) || null,
      status: statusLabel(element.status), news: String(element.news || '').trim() || null,
      chanceOfPlayingNextRound: chance(element.chance_of_playing_next_round), chanceOfPlayingThisRound: chance(element.chance_of_playing_this_round),
    };
  });
}

function sourceKey(seasonLabel, sourceId) {
  return `${seasonLabel}:${sourceId}`;
}

function findTeam(db, seasonLabel, row) {
  const mapped = resolve(db, SOURCE, 'team', sourceKey(seasonLabel, row.teamSourceId));
  if (mapped) return mapped;
  const wanted = teamKey(row.teamName || '');
  if (!wanted) return null;
  const matches = db.prepare('SELECT id, name FROM football_teams').all().filter(team => teamKey(team.name) === wanted);
  if (matches.length !== 1) return null;
  mapSourceId(db, {source: SOURCE, kind: 'team', sourceId: sourceKey(seasonLabel, row.teamSourceId), entityId: matches[0].id, confidence: 'name', sourceName: row.teamName});
  return matches[0].id;
}

function findPlayer(db, seasonLabel, row, teamId) {
  const sourceId = sourceKey(seasonLabel, row.sourcePlayerId);
  const mapped = resolve(db, SOURCE, 'player', sourceId);
  if (mapped) return mapped;
  const candidates = db.prepare('SELECT id, display_name AS displayName FROM football_players').all().filter(player => sameTokenSet(player.displayName, row.name));
  if (teamId && candidates.length > 1) {
    const teamPlayers = new Set(db.prepare('SELECT DISTINCT player_id AS playerId FROM football_player_lines WHERE team_id = ?').all(teamId).map(item => item.playerId));
    const contextual = candidates.filter(player => teamPlayers.has(player.id));
    if (contextual.length) candidates.splice(0, candidates.length, ...contextual);
  }
  if (candidates.length !== 1) return null;
  mapSourceId(db, {source: SOURCE, kind: 'player', sourceId, entityId: candidates[0].id, confidence: 'name', sourceName: row.name});
  return candidates[0].id;
}

function reviewFilePath(value, capturedAt) {
  if (value) return value;
  const date = String(capturedAt).slice(0, 10) || new Date().toISOString().slice(0, 10);
  return path.join(__dirname, '..', 'data', 'repairs', `football-player-status-review-${date}.json`);
}

function importFplStatusSnapshot(db, {payload, seasonLabel, capturedAt = new Date().toISOString(), reviewPath = null, dryRun = false} = {}) {
  const premierLeague = lookupCompetitionId('Premier League');
  const normalized = normalizeSeason({source: SOURCE, competitionId: premierLeague, label: seasonLabel}).label;
  const rows = parseFplPayload(payload);
  if (dryRun) return {dryRun: true, seasonLabel: normalized, capturedAt, rows: rows.length, linked: null, unlinked: null};
  const unlinked = [];
  let linked = 0;
  transaction(db, () => {
    const insert = db.prepare(`INSERT INTO football_player_status_snapshots
      (captured_at, source, season_label, source_player_id, player_id, team_source_id, status, news,
       chance_of_playing_next_round, chance_of_playing_this_round)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(captured_at, source, season_label, source_player_id) DO UPDATE SET
        player_id = excluded.player_id, team_source_id = excluded.team_source_id, status = excluded.status,
        news = excluded.news, chance_of_playing_next_round = excluded.chance_of_playing_next_round,
        chance_of_playing_this_round = excluded.chance_of_playing_this_round`);
    for (const row of rows) {
      const teamId = findTeam(db, normalized, row);
      const playerId = findPlayer(db, normalized, row, teamId);
      insert.run(capturedAt, SOURCE, normalized, row.sourcePlayerId, playerId, row.teamSourceId, row.status, row.news,
        row.chanceOfPlayingNextRound, row.chanceOfPlayingThisRound);
      if (playerId) linked += 1;
      else unlinked.push({...row, playerId: null});
    }
  });
  const outputPath = reviewFilePath(reviewPath, capturedAt);
  fs.mkdirSync(path.dirname(outputPath), {recursive: true});
  fs.writeFileSync(outputPath, `${JSON.stringify({source: SOURCE, capturedAt, seasonLabel: normalized, unlinked}, null, 2)}\n`);
  return {dryRun: false, seasonLabel: normalized, capturedAt, rows: rows.length, linked, unlinked: unlinked.length, reviewPath: outputPath};
}

async function fetchFplStatus({fetchImpl = globalThis.fetch, baseUrl = DEFAULT_URL} = {}) {
  let response;
  try { response = await fetchImpl(baseUrl, {headers: {accept: 'application/json'}, redirect: 'error'}); }
  catch (error) { throw new Error(`FPL status request failed: ${error.message}`); }
  if (!response?.ok) throw new Error(`FPL status request failed with HTTP ${response?.status || 0}`);
  try { return await response.json(); }
  catch { throw new Error('FPL status response was not valid JSON'); }
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log, fetchImpl = globalThis.fetch) {
  const options = parseArgs(argv);
  if (options.help) { log('Usage: npm run snapshot-fpl-status -- [--season 2026/27] [--captured-at ISO] [--review-path file] [--dry-run]'); return {help: true}; }
  const payload = await fetchFplStatus({fetchImpl, baseUrl: options.url});
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try { const result = importFplStatusSnapshot(db, {...options, seasonLabel: options.season, payload}); log(JSON.stringify({database, ...result})); return result; }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => { console.error(`FPL status snapshot failed: ${error.message}`); process.exitCode = 1; });
}

module.exports = {DEFAULT_URL, parseArgs, parseFplPayload, importFplStatusSnapshot, fetchFplStatus, main};
