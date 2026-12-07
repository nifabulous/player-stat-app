'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('./db');
const {backupDatabase} = require('./migrations');
const {normalizePersonName} = require('./identity');
const {mapBasketballPosition} = require('./positions');
const {getPlayerAlias, putPlayerAlias} = require('./canonical-store');

const ROOT = path.join(__dirname, '..');
const DEFAULT_DB = path.join(ROOT, 'data', 'app.db');
const DEFAULT_OVERRIDES = path.join(ROOT, 'data', 'player-position-overrides.json');
const POSITION_CODES = new Set(['PG', 'SG', 'SF', 'PF', 'C']);
const TEAM_NAMES = Object.freeze({
  ATL: 'Atlanta Hawks', BOS: 'Boston Celtics', BRK: 'Brooklyn Nets', CHO: 'Charlotte Hornets',
  CHI: 'Chicago Bulls', CLE: 'Cleveland Cavaliers', DAL: 'Dallas Mavericks', DEN: 'Denver Nuggets',
  DET: 'Detroit Pistons', GSW: 'Golden State Warriors', HOU: 'Houston Rockets', IND: 'Indiana Pacers',
  LAC: 'Los Angeles Clippers', LAL: 'Los Angeles Lakers', MEM: 'Memphis Grizzlies', MIA: 'Miami Heat',
  MIL: 'Milwaukee Bucks', MIN: 'Minnesota Timberwolves', NOP: 'New Orleans Pelicans', NYK: 'New York Knicks',
  OKC: 'Oklahoma City Thunder', ORL: 'Orlando Magic', PHI: 'Philadelphia 76ers', PHO: 'Phoenix Suns',
  POR: 'Portland Trail Blazers', SAC: 'Sacramento Kings', SAS: 'San Antonio Spurs', TOR: 'Toronto Raptors',
  UTA: 'Utah Jazz', WAS: 'Washington Wizards',
});
const TEAM_ABBREVIATIONS = Object.freeze(Object.fromEntries(Object.entries(TEAM_NAMES).map(([abbr, name]) => [name, abbr])));

function parseCsvLine(line) {
  const fields = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index++; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) {
      fields.push(value); value = '';
    } else value += character;
  }
  fields.push(value);
  return fields;
}

function parseCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter(line => line.trim() !== '');
  if (lines.length === 0) return [];
  const headers = parseCsvLine(lines.shift()).map(value => value.trim());
  return lines.map(line => Object.fromEntries(headers.map((header, index) => [header, parseCsvLine(line)[index] ?? ''])));
}

function readCsv(filePath) {
  return parseCsv(fs.readFileSync(filePath, 'utf8'));
}

function stableUuid(value) {
  const bytes = crypto.createHash('sha256').update(String(value)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sourceUrl(teamName, season) {
  const abbreviation = TEAM_ABBREVIATIONS[teamName];
  const startYear = String(season).slice(0, 4);
  const rosterYear = /^\d{4}$/.test(startYear) ? Number(startYear) + 1 : Number(startYear.split('/')[0]) + 1;
  return abbreviation ? `https://www.basketball-reference.com/teams/${abbreviation}/${rosterYear}.html` : 'https://www.basketball-reference.com/';
}

function positionFromRaw(raw) {
  const normalized = mapBasketballPosition(raw);
  if (!normalized.primaryPosition) throw new Error(`unsupported basketball position: ${raw}`);
  return normalized;
}

function teamIdFor(db, teamName) {
  const row = db.prepare("SELECT id FROM canonical_teams WHERE sport = 'basketball' AND league = 'NBA' AND lower(name) = lower(?)").get(teamName);
  if (!row) throw new Error(`basketball team not found: ${teamName}`);
  return row.id;
}

function stableProviderPlayerId(teamAbbreviation, name) {
  return `br:${teamAbbreviation}:${normalizePersonName(name).replace(/\s+/g, '-')}`;
}

function findExistingPlayer(db, name, teamId, season) {
  const normalized = normalizePersonName(name);
  const candidates = db.prepare("SELECT id, display_name AS displayName FROM canonical_players WHERE sport = 'basketball'").all()
    .filter(row => normalizePersonName(row.displayName) === normalized);
  if (candidates.length === 1) return candidates[0].id;
  const compatible = candidates.filter(row => db.prepare('SELECT 1 AS found FROM player_aliases WHERE canonical_player_id = ? AND season = ? AND canonical_team_id = ? LIMIT 1').get(row.id, season, teamId));
  return compatible.length === 1 ? compatible[0].id : null;
}

function ensureCanonicalPlayer(db, {id, name, now}) {
  const existing = db.prepare('SELECT id FROM canonical_players WHERE id = ?').get(id);
  if (!existing) db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, \'basketball\', ?, NULL, ?)').run(id, name, now);
  return !existing;
}

function upsertPosition(db, {playerId, season, primaryPosition, secondaryPosition, source, confidence, sourceUrl, retrievedAt}) {
  const previous = db.prepare('SELECT primary_position AS primaryPosition, secondary_position AS secondaryPosition, source FROM player_positions WHERE player_id = ? AND season = ?').get(playerId, season);
  db.prepare(`INSERT INTO player_positions (player_id, season, primary_position, secondary_position, source, confidence, source_url, retrieved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(player_id, season) DO UPDATE SET primary_position = excluded.primary_position, secondary_position = excluded.secondary_position,
      source = excluded.source, confidence = excluded.confidence, source_url = excluded.source_url, retrieved_at = excluded.retrieved_at`).run(
    playerId, season, primaryPosition, secondaryPosition ?? null, source, confidence, sourceUrl, retrievedAt);
  return !previous || previous.primaryPosition !== primaryPosition || previous.secondaryPosition !== (secondaryPosition ?? null) || previous.source !== source;
}

function upsertAlias(db, {playerId, providerPlayerId, name, teamId, season, sourceUrl}) {
  const existing = getPlayerAlias(db, 'basketball-reference', providerPlayerId, season);
  if (existing && existing.canonicalPlayerId !== playerId) throw new Error(`Basketball-Reference player alias is already bound: ${providerPlayerId}`);
  if (!existing) putPlayerAlias(db, {
    provider: 'basketball-reference', providerPlayerId, season, canonicalPlayerId: playerId, providerName: name,
    canonicalTeamId: teamId, resolution: 'reviewed', confidence: 1, sourceUrl,
  });
  else db.prepare('UPDATE player_aliases SET provider_name = ?, canonical_team_id = ?, resolution = \'reviewed\', confidence = 1, source_url = ? WHERE provider = \'basketball-reference\' AND provider_player_id = ? AND season = ?').run(name, teamId, sourceUrl, providerPlayerId, season);
}

function importBasketballPositions(db, {season = '2026/27', verifiedRows = [], missingRows = [], now = new Date().toISOString()} = {}) {
  if (!Array.isArray(verifiedRows) || !Array.isArray(missingRows)) throw new Error('verifiedRows and missingRows must be arrays');
  const overrides = [];
  let positionsChanged = 0;
  let rosterAdded = 0;
  const write = () => {
    for (const row of verifiedRows) {
      const teamName = row.team;
      const teamId = teamIdFor(db, teamName);
      const position = positionFromRaw(row.verified_position);
      const url = sourceUrl(teamName, season);
      ensureCanonicalPlayer(db, {id: row.player_id, name: row.player, now});
      upsertAlias(db, {playerId: row.player_id, providerPlayerId: row.player_id, name: row.player, teamId, season, sourceUrl: url});
      if (upsertPosition(db, {playerId: row.player_id, season, ...position, source: 'verified', confidence: 1, sourceUrl: url, retrievedAt: now})) positionsChanged++;
      db.prepare("UPDATE players SET pos = ? WHERE id = ? AND sport = 'basketball'").run(position.primaryPosition, row.player_id);
      overrides.push({canonicalPlayerId: row.player_id, season, primaryPosition: position.primaryPosition, secondaryPosition: position.secondaryPosition, sourceUrl: url, retrievedAt: now, reviewerNote: row.note || row.source || 'Basketball-Reference roster verified'});
    }
    for (const row of missingRows) {
      const teamName = TEAM_NAMES[String(row.bbref_team || '').trim().toUpperCase()];
      if (!teamName) throw new Error(`unknown Basketball-Reference team abbreviation: ${row.bbref_team}`);
      const teamId = teamIdFor(db, teamName);
      const position = positionFromRaw(row.position);
      const providerPlayerId = stableProviderPlayerId(String(row.bbref_team).trim().toUpperCase(), row.player);
      const url = sourceUrl(teamName, season);
      const existingId = findExistingPlayer(db, row.player, teamId, season);
      const playerId = existingId || stableUuid(`basketball-reference|${season}|${teamName}|${normalizePersonName(row.player)}`);
      if (ensureCanonicalPlayer(db, {id: playerId, name: row.player, now})) rosterAdded++;
      upsertAlias(db, {playerId, providerPlayerId, name: row.player, teamId, season, sourceUrl: url});
      if (upsertPosition(db, {playerId, season, ...position, source: 'verified', confidence: 1, sourceUrl: url, retrievedAt: now})) positionsChanged++;
      db.prepare("UPDATE players SET pos = ? WHERE id = ? AND sport = 'basketball'").run(position.primaryPosition, playerId);
      overrides.push({canonicalPlayerId: playerId, season, primaryPosition: position.primaryPosition, secondaryPosition: position.secondaryPosition, sourceUrl: url, retrievedAt: now, reviewerNote: 'Basketball-Reference current roster; imported from the verified roster worksheet'});
    }
  };
  db.exec('BEGIN IMMEDIATE');
  try { write(); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
  return {verified: verifiedRows.length, rosterAdded, positionsChanged, overrides};
}

function positionImportNeedsBackup(db, {season = '2026/27', verifiedRows = [], missingRows = []} = {}) {
  const samePosition = (playerId, primaryPosition, secondaryPosition = null) => {
    const row = db.prepare('SELECT primary_position AS primaryPosition, secondary_position AS secondaryPosition FROM player_positions WHERE player_id = ? AND season = ?').get(playerId, season);
    const legacy = db.prepare("SELECT pos FROM players WHERE id = ? AND sport = 'basketball'").get(playerId);
    return Boolean(row && row.primaryPosition === primaryPosition && (row.secondaryPosition || null) === (secondaryPosition || null)
      && (!legacy || legacy.pos === primaryPosition));
  };
  for (const row of verifiedRows) {
    const teamId = teamIdFor(db, row.team);
    const position = positionFromRaw(row.verified_position);
    const playerId = row.player_id || findExistingPlayer(db, row.player, teamId, season);
    if (!playerId || !samePosition(playerId, position.primaryPosition, position.secondaryPosition)) return true;
  }
  for (const row of missingRows) {
    const teamName = TEAM_NAMES[String(row.bbref_team || '').trim().toUpperCase()];
    if (!teamName) throw new Error(`unknown Basketball-Reference team abbreviation: ${row.bbref_team}`);
    const teamId = teamIdFor(db, teamName);
    const position = positionFromRaw(row.position);
    const playerId = findExistingPlayer(db, row.player, teamId, season);
    if (!playerId || !samePosition(playerId, position.primaryPosition, position.secondaryPosition)) return true;
  }
  return false;
}

function mergeOverrides(filePath, rows) {
  const current = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : {version: 1, players: []};
  if (!current || current.version !== 1 || !Array.isArray(current.players)) throw new Error('position override file must have version 1 and players');
  const merged = new Map(current.players.map(row => [`${row.canonicalPlayerId}|${row.season}`, row]));
  for (const row of rows) merged.set(`${row.canonicalPlayerId}|${row.season}`, row);
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  fs.writeFileSync(filePath, `${JSON.stringify({version: 1, players: [...merged.values()].sort((a, b) => `${a.season}|${a.canonicalPlayerId}`.localeCompare(`${b.season}|${b.canonicalPlayerId}`))}, null, 2)}\n`);
}

function parseArgs(argv = process.argv.slice(2)) {
  const args = {verified: null, missing: null, db: DEFAULT_DB, overrides: DEFAULT_OVERRIDES, season: '2026/27'};
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i];
    if (value === '--verified') args.verified = argv[++i];
    else if (value === '--missing') args.missing = argv[++i];
    else if (value === '--db') args.db = argv[++i];
    else if (value === '--overrides') args.overrides = argv[++i];
    else if (value === '--season') args.season = argv[++i];
    else throw new Error(`unknown argument: ${value}`);
  }
  if (!args.verified || !args.missing) throw new Error('--verified and --missing are required');
  return args;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const db = openDb(args.db);
  try {
    const verifiedRows = readCsv(args.verified);
    const missingRows = readCsv(args.missing);
    if (args.db !== ':memory:' && positionImportNeedsBackup(db, {season: args.season, verifiedRows, missingRows})) backupDatabase(args.db);
    const result = importBasketballPositions(db, {season: args.season, verifiedRows, missingRows});
    mergeOverrides(args.overrides, result.overrides);
    process.stdout.write(`${JSON.stringify({verified: result.verified, rosterAdded: result.rosterAdded, positionsChanged: result.positionsChanged, overrides: result.overrides.length})}\n`);
    return result;
  } finally { db.close(); }
}

if (require.main === module) {
  try { main(); }
  catch (error) { process.stderr.write(`Basketball position import failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {TEAM_NAMES, parseCsv, positionFromRaw, stableUuid, importBasketballPositions, positionImportNeedsBackup, mergeOverrides, parseArgs, main};
