#!/usr/bin/env node
'use strict';

// Import a local dcaribou/transfermarkt-datasets drop. The importer intentionally has no network
// path: the dataset is frozen, and the user controls when a downloaded copy enters the app.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const readline = require('node:readline');
const {openDb} = require('./db');
const {importSourceSeason} = require('./football-import');
const {COMPETITIONS, ESTABLISHED_COMPETITION_IDS, normalizeSeason, normalizeText, competitionId: lookupCompetitionId} = require('./football-normalize');
const {loadDotEnv} = require('./env');

const DEFAULT_DIR = path.join(__dirname, '..', 'data', 'transfermarkt');
const SOURCE = 'transfermarkt';
const COMPETITION_CODES = Object.freeze({
  GB1: 'Premier League', ES1: 'La Liga', L1: 'Bundesliga', IT1: 'Serie A', FR1: 'Ligue 1',
  NL1: 'Eredivisie', PO1: 'Primeira Liga', BE1: 'Belgian Pro League', SC1: 'Scottish Premiership',
  TR1: 'Turkish Super Lig', A1: 'Austrian Bundesliga', C1: 'Swiss Super League', SA1: 'Saudi Pro League',
  MEX1: 'Liga MX', MLS: 'Major League Soccer', BRA1: 'Brazilian Serie A', AR1: 'Argentine Liga Profesional',
  J1: 'J1 League', K1: 'K League 1', CSL: 'Chinese Super League', CL: 'UEFA Champions League',
  'PREMIER-LEAGUE': 'Premier League', LALIGA: 'La Liga', BUNDESLIGA: 'Bundesliga', 'SERIE-A': 'Serie A',
  'LIGUE-1': 'Ligue 1', 'EREDIVISIE': 'Eredivisie', 'PRIMEIRA-LIGA': 'Primeira Liga',
  'MAJOR-LEAGUE-SOCCER': 'Major League Soccer', 'UEFA-CHAMPIONS-LEAGUE': 'UEFA Champions League',
});

function parseArgs(argv = []) {
  const options = {dir: DEFAULT_DIR, competition: null, fromSeason: 2020, dryRun: false};
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--dir') options.dir = path.resolve(argv[++i] || '');
    else if (value.startsWith('--dir=')) options.dir = path.resolve(value.slice(6));
    else if (value === '--competition') options.competition = argv[++i] || null;
    else if (value.startsWith('--competition=')) options.competition = value.slice(14);
    else if (value === '--from-season') options.fromSeason = Number(argv[++i]);
    else if (value.startsWith('--from-season=')) options.fromSeason = Number(value.slice(14));
    else if (value === '--dry-run') options.dryRun = true;
    else if (value === '--help' || value === '-h') return {help: true};
    else throw new Error(`unknown option "${value}"`);
  }
  if (!Number.isInteger(options.fromSeason) || options.fromSeason < 2000 || options.fromSeason > 2100) {
    throw new Error('--from-season must be a year between 2000 and 2100');
  }
  return options;
}

function csvFields(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { field += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) { fields.push(field); field = ''; }
    else field += char;
  }
  if (quoted) throw new Error('unterminated CSV quote');
  fields.push(field);
  return fields;
}

function csvValue(value) {
  const text = String(value ?? '').trim();
  return text === '' || text.toLowerCase() === 'null' ? null : text;
}

async function* csvRows(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`missing Transfermarkt file ${filePath}`);
  const input = fs.createReadStream(filePath);
  const stream = filePath.endsWith('.gz') ? input.pipe(zlib.createGunzip()) : input;
  stream.setEncoding('utf8');
  const lines = readline.createInterface({input: stream, crlfDelay: Infinity});
  let header;
  for await (const raw of lines) {
    const line = raw.replace(/^\uFEFF/, '');
    if (header === undefined) { header = csvFields(line); continue; }
    if (!line.trim()) continue;
    const values = csvFields(line);
    const row = {};
    for (let i = 0; i < header.length; i += 1) row[header[i]] = csvValue(values[i]);
    yield row;
  }
}

function fileFor(dir, name) {
  const plain = path.join(dir, `${name}.csv`);
  if (fs.existsSync(plain)) return plain;
  const gz = `${plain}.gz`;
  if (fs.existsSync(gz)) return gz;
  throw new Error(`missing Transfermarkt file ${plain} or ${gz}`);
}

function number(value, fallback = null) {
  const parsed = Number(value);
  return value === null || value === undefined || value === '' || !Number.isFinite(parsed) ? fallback : parsed;
}

function integer(value, fallback = null) {
  const parsed = number(value, fallback);
  return parsed === null ? null : Math.trunc(parsed);
}

function birthDateValue(value) {
  const match = String(value ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function canonicalCompetition(row) {
  const rawCompetitionCode = String(row.competition_code || '').trim();
  const rawName = COMPETITION_CODES[rawCompetitionCode] || COMPETITION_CODES[rawCompetitionCode.toUpperCase()] || null;
  const domesticCode = String(row.domestic_league_code || '').trim();
  const domesticName = COMPETITION_CODES[domesticCode] || COMPETITION_CODES[domesticCode.toUpperCase()] || null;
  if (rawName && domesticName && normalizeText(rawCompetitionCode).replace(/ /g, '-') === normalizeText(rawName).replace(/ /g, '-')) return domesticName;
  if (rawName) return rawName;
  // Older excerpts sometimes carry only the compact domestic code. Do not use
  // domestic_league_code as a blanket fallback: cup competitions inherit their
  // league's code and must not be imported as league matches.
  if (!rawCompetitionCode) {
    const domesticCode = String(row.domestic_league_code || '').trim();
    if (COMPETITION_CODES[domesticCode] || COMPETITION_CODES[domesticCode.toUpperCase()]) return COMPETITION_CODES[domesticCode] || COMPETITION_CODES[domesticCode.toUpperCase()];
  }
  const name = String(row.name || '').trim();
  const normalizedName = normalizeText(name);
  // Only competitions registered before the P1 targets: a Transfermarkt cup or lower-division row must not start importing
  // just because the registry grew.
  const match = Object.entries(COMPETITIONS).filter(([id]) => ESTABLISHED_COMPETITION_IDS.has(id)).map(([, meta]) => meta).find(meta => [meta.name, ...meta.aliases].some(value => normalizeText(value) === normalizedName || normalizeText(value).replace(/ /g, '-') === name.toLowerCase()));
  return match?.name || null;
}

function seasonLabel(competition, startYear) {
  const normalized = normalizeSeason({source: SOURCE, competitionId: lookupCompetitionId(competition), label: String(startYear)});
  return normalized.label;
}

function lineupRole(type, minutes) {
  const text = String(type || '').toLowerCase();
  if (text.includes('starting')) return 'starter';
  return number(minutes, 0) > 0 ? 'sub_used' : 'sub_unused';
}

async function loadRows(dir, options) {
  const competitions = new Map();
  for await (const row of csvRows(fileFor(dir, 'competitions'))) {
    const name = canonicalCompetition(row);
    if (name) competitions.set(String(row.competition_id), name);
  }
  const selected = options.competition ? new Set(options.competition.split(',').map(item => item.trim()).filter(Boolean)) : null;
  const players = new Map();
  for await (const row of csvRows(fileFor(dir, 'players'))) players.set(String(row.player_id), row);
  const games = new Map();
  for await (const row of csvRows(fileFor(dir, 'games'))) {
    const competition = competitions.get(String(row.competition_id));
    const start = integer(row.season);
    if (!competition || !start || start < options.fromSeason || (selected && !selected.has(competition))) continue;
    const key = `${competition}|${seasonLabel(competition, start)}`;
    if (!games.has(key)) games.set(key, {competition, season: seasonLabel(competition, start), rows: new Map(), appearances: new Map(), lineups: new Map()});
    games.get(key).rows.set(String(row.game_id), row);
  }
  const wantedGames = new Set([...games.values()].flatMap(group => [...group.rows.keys()]));
  for await (const row of csvRows(fileFor(dir, 'appearances'))) {
    const gameId = String(row.game_id);
    if (!wantedGames.has(gameId)) continue;
    const game = [...games.values()].find(group => group.rows.has(gameId));
    const list = game.appearances.get(gameId) || [];
    list.push(row); game.appearances.set(gameId, list);
  }
  for await (const row of csvRows(fileFor(dir, 'game_lineups'))) {
    const gameId = String(row.game_id);
    if (!wantedGames.has(gameId)) continue;
    const game = [...games.values()].find(group => group.rows.has(gameId));
    const list = game.lineups.get(gameId) || [];
    list.push(row); game.lineups.set(gameId, list);
  }
  return {games, players};
}

function toMatch(group, game, players) {
  const gameId = String(game.game_id);
  const appearances = group.appearances.get(gameId) || [];
  const appearanceByPlayer = new Map(appearances.map(row => [String(row.player_id), row]));
  const lineups = group.lineups.get(gameId) || [];
  const lines = appearances.map(row => {
    const player = players.get(String(row.player_id)) || {};
    return {sourcePlayerId: `tm-${row.player_id}`, sourceTeamId: `tm-${row.player_club_id}`,
      name: row.player_name || player.name || `Transfermarkt player ${row.player_id}`, position: player.position || null,
      birthDate: birthDateValue(player.date_of_birth), minutes: number(row.minutes_played, 0),
      stats: {goals: integer(row.goals), assists: integer(row.assists), yellow_cards: integer(row.yellow_cards), red_cards: integer(row.red_cards)}};
  });
  const lineupEntries = lineups.map(row => {
    const appearance = appearanceByPlayer.get(String(row.player_id));
    const player = players.get(String(row.player_id)) || {};
    return {sourcePlayerId: `tm-${row.player_id}`, sourceTeamId: `tm-${row.club_id}`,
      name: row.player_name || player.name || `Transfermarkt player ${row.player_id}`, position: row.position || player.position || null,
      birthDate: birthDateValue(player.date_of_birth), role: lineupRole(row.type, appearance?.minutes_played)};
  });
  return {sourceMatchId: `tm-${gameId}`, date: game.date, status: 'finished',
    sourceUrl: game.url, home: {sourceTeamId: `tm-${game.home_club_id}`, name: game.home_club_name, score: integer(game.home_club_goals)},
    away: {sourceTeamId: `tm-${game.away_club_id}`, name: game.away_club_name, score: integer(game.away_club_goals)},
    lines, lineups: lineupEntries};
}

async function importTransfermarktDirectory(db, options = {}) {
  const parsed = {...parseArgs([]), ...options};
  let loaded;
  try {
    loaded = await loadRows(parsed.dir, parsed);
  } catch (error) {
    if (parsed.dryRun && /^missing Transfermarkt file /.test(error.message)) return {dryRun: true, groups: [], warnings: [error.message]};
    throw error;
  }
  const {games, players} = loaded;
  const groups = [...games.values()].map(group => ({...group, matches: [...group.rows.values()].map(row => toMatch(group, row, players))}));
  const summary = groups.map(group => ({competition: group.competition, season: group.season, matches: group.matches.length,
    lines: group.matches.reduce((sum, match) => sum + match.lines.length, 0), lineups: group.matches.reduce((sum, match) => sum + match.lineups.length, 0)}));
  if (parsed.dryRun) return {dryRun: true, groups: summary};
  const results = groups.map(group => importSourceSeason(db, {source: SOURCE, competition: group.competition, seasonLabel: group.season, matches: group.matches}));
  return {dryRun: false, groups: summary, results};
}

async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const options = parseArgs(argv);
  if (options.help) { log('Usage: npm run import-transfermarkt -- [--dir data/transfermarkt] [--competition NAME[,NAME...]] [--from-season 2020] [--dry-run]'); return {help: true}; }
  const database = env.PSL_DB || path.join(__dirname, '..', 'data', 'app.db');
  const db = openDb(database);
  try { const result = await importTransfermarktDirectory(db, options); log(JSON.stringify({database, ...result})); return result; }
  finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().catch(error => { console.error(`Transfermarkt import failed: ${error.message}`); process.exitCode = 1; });
}

module.exports = {COMPETITION_CODES, parseArgs, csvFields, canonicalCompetition, birthDateValue, seasonLabel, lineupRole, importTransfermarktDirectory, main};
