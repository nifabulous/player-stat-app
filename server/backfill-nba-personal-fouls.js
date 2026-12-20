#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {openDb, readSport} = require('./db');
const {loadDotEnv} = require('./env');
const {ApiClient, DEFAULT_LIMIT} = require('./providers/http');
const apiNba = require('./providers/api-nba');
const {applyPersonalFoulRows, coverageReport, personalFoulsFromCounts} = require('./personal-fouls-coverage');
const {fetchEspnPersonalFoulBatch} = require('./personal-fouls-espn-source');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function parseArgs(argv = []) {
  const args = {dryRun: false, source: null, input: null, season: null, provider: 'api-nba', gameIds: [], limit: null, observedAt: null, importedAt: null};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--source' || arg === '--input') args.input = argv[++index];
    else if (arg.startsWith('--source=') || arg.startsWith('--input=')) args.input = arg.slice(arg.indexOf('=') + 1);
    else if (arg === '--season') args.season = argv[++index];
    else if (arg.startsWith('--season=')) args.season = arg.slice('--season='.length);
    else if (arg === '--provider') args.provider = argv[++index];
    else if (arg.startsWith('--provider=')) args.provider = arg.slice('--provider='.length);
    else if (arg === '--game-id') args.gameIds.push(argv[++index]);
    else if (arg.startsWith('--game-id=')) args.gameIds.push(arg.slice('--game-id='.length));
    else if (arg === '--limit') args.limit = Number(argv[++index]);
    else if (arg.startsWith('--limit=')) args.limit = Number(arg.slice('--limit='.length));
    else if (arg === '--observed-at') args.observedAt = argv[++index];
    else if (arg.startsWith('--observed-at=')) args.observedAt = arg.slice('--observed-at='.length);
    else if (arg === '--imported-at') args.importedAt = argv[++index];
    else if (arg.startsWith('--imported-at=')) args.importedAt = arg.slice('--imported-at='.length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (args.season && !/^\d{4}(?:\/\d{2})?$/.test(args.season)) throw new Error('--season must be YYYY or YYYY/YY');
  if (args.limit !== null && (!Number.isInteger(args.limit) || args.limit < 1)) throw new Error('--limit must be a positive integer');
  for (const [name, value] of [['--observed-at', args.observedAt], ['--imported-at', args.importedAt]]) {
    if (value !== null && !Number.isFinite(Date.parse(value))) throw new Error(`${name} must be a valid timestamp`);
  }
  return args;
}

function seasonLabel(value) {
  const text = String(value || '2026/27');
  return /^\d{4}$/.test(text) ? `${text}/${String((Number(text) + 1) % 100).padStart(2, '0')}` : text;
}

function readInput(file) {
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(body)) return {games: body};
  if (!body || typeof body !== 'object' || !Array.isArray(body.games)) throw new Error('backfill input must contain a games array');
  return body;
}

function flattenBackfillGames(batch, {gameIds = [], limit = null} = {}) {
  const allow = gameIds.length ? new Set(gameIds.map(String)) : null;
  const games = (batch.games || []).filter(game => !allow || allow.has(String(game.gameId || game.providerGameId || game.id)));
  const selected = limit === null ? games : games.slice(0, limit);
  const teamNames = new Map((batch.teams || []).map(team => [String(team.providerTeamId || team.id), team.name]));
  const rows = [];
  for (const game of selected) {
    for (const line of game.playerLines || game.lines || []) {
      const providerIdentity = Boolean(line.providerPlayerId || ((game.providerGameId || game.id) && line.playerId && (line.name || line.providerName)));
      const personalFouls = personalFoulsFromCounts(line.counts || line);
      rows.push({
        gameId: game.canonicalGameId || (!game.providerGameId ? game.gameId : null),
        providerGameId: game.providerGameId || game.id || null,
        playerId: line.canonicalPlayerId || (!providerIdentity ? line.playerId : null),
        providerPlayerId: line.providerPlayerId || (providerIdentity ? line.playerId : null) || null,
        providerName: line.providerName || line.name || null,
        scheduledAt: game.scheduledAt || game.date || null,
        homeProviderTeamId: game.homeProviderTeamId || game.homeTeamId || game.teams?.[0] || null,
        awayProviderTeamId: game.awayProviderTeamId || game.awayTeamId || game.teams?.[1] || null,
        homeTeamName: game.homeTeamName || teamNames.get(String(game.homeProviderTeamId || game.homeTeamId || game.teams?.[0])) || null,
        awayTeamName: game.awayTeamName || teamNames.get(String(game.awayProviderTeamId || game.awayTeamId || game.teams?.[1])) || null,
        personalFouls,
        counts: {pf: personalFouls},
        sourceRecordId: line.sourceRecordId || line.providerPlayerId || null,
        payload: {game: game.providerGameId || game.id || game.gameId, player: line.providerPlayerId || line.playerId, personalFouls},
      });
    }
  }
  return {rows, games: selected};
}

function resolveProviderIdentities(db, rows, {provider = 'api-nba', season} = {}) {
  const gameByProvider = db.prepare(`SELECT game_id AS gameId FROM game_sources WHERE provider = ? AND provider_game_id = ? LIMIT 1`);
  const alias = db.prepare(`SELECT canonical_player_id AS playerId FROM player_aliases
    WHERE provider = ? AND provider_player_id = ? AND season = ? LIMIT 1`);
  const gameBySchedule = db.prepare(`SELECT g.id AS gameId FROM games g
    JOIN canonical_teams ht ON ht.id = g.home_team_id JOIN canonical_teams at ON at.id = g.away_team_id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ?
      AND julianday(g.scheduled_at) = julianday(?) AND lower(ht.name) = lower(?) AND lower(at.name) = lower(?) LIMIT 1`);
  const playerByExistingLine = db.prepare(`SELECT l.player_id AS playerId FROM player_game_lines l
    JOIN canonical_players p ON p.id = l.player_id
    WHERE l.game_id = ? AND (lower(trim(p.display_name)) = lower(trim(?)) OR lower(trim(COALESCE(p.preferred_name, ''))) = lower(trim(?))) LIMIT 1`);
  return rows.map(row => {
    const providerGame = row.providerGameId ? gameByProvider.get(provider, row.providerGameId)?.gameId : null;
    const gameId = row.gameId || providerGame || (row.scheduledAt && row.homeTeamName && row.awayTeamName
      ? gameBySchedule.get(season, new Date(row.scheduledAt).toISOString(), row.homeTeamName, row.awayTeamName)?.gameId : null);
    const providerPlayer = row.providerPlayerId ? alias.get(provider, row.providerPlayerId, season)?.playerId : null;
    const playerId = row.playerId || providerPlayer || (gameId && row.providerName
      ? playerByExistingLine.get(gameId, row.providerName, row.providerName)?.playerId : null);
    return {...row, gameId, playerId};
  });
}

function fetchApiBackfill({db, env = process.env, season, now, gameIds = [], limit = null, fetchImpl = globalThis.fetch}) {
  const client = new ApiClient({
    baseUrl: env.PSL_API_NBA_BASE_URL || 'https://v2.nba.api-sports.io',
    apiKey: env.PSL_API_NBA_KEY,
    db,
    dailyLimit: Number(env.PSL_DAILY_REQUEST_LIMIT || DEFAULT_LIMIT),
    fetchImpl,
    now: () => new Date(now),
    scope: 'basketball',
  });
  const providerGameIds = db.prepare(`SELECT gs.provider_game_id AS providerGameId
    FROM games g JOIN game_sources gs ON gs.game_id = g.id
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      AND gs.provider = 'api-nba' ORDER BY g.scheduled_at ASC`).all(season).map(row => row.providerGameId);
  // The generic provider adapter fetches a complete season.  It is intentionally
  // kept behind an injectable client so tests and dry runs never require a key.
  return apiNba.fetchSeason({client, league: env.PSL_BASKETBALL_LEAGUE || 'standard', season: season.slice(0, 4)})
    .then(batch => flattenBackfillGames(batch, {gameIds: gameIds.length ? gameIds : providerGameIds, limit}));
}

async function runBackfill({db, season = '2026/27', source = null, provider = 'api-nba', input = null, rows = null, dryRun = false,
  gameIds = [], limit = null, now = new Date().toISOString(), observedAt = now, importedAt = now, fetchImpl = globalThis.fetch} = {}) {
  if (Date.parse(importedAt) < Date.parse(now)) throw new Error('importedAt cannot be backdated before the actual import time');
  const before = coverageReport(db, {season});
  let flattened;
  if (Array.isArray(rows)) flattened = {rows, games: []};
  else if (input && input !== 'espn-schedule' && input !== 'api-nba') flattened = flattenBackfillGames(readInput(input), {gameIds, limit});
  else if (source && source !== 'api-nba' && source !== 'espn-schedule') flattened = flattenBackfillGames(readInput(source), {gameIds, limit});
  else if (provider === 'espn-schedule' || input === 'espn-schedule' || source === 'espn-schedule') {
    const batch = await fetchEspnPersonalFoulBatch({db, season, now, gameIds, limit, fetchImpl});
    flattened = flattenBackfillGames(batch, {gameIds: [], limit: null});
    provider = 'espn-schedule';
  }
  else flattened = await fetchApiBackfill({db, env: process.env, season, now, gameIds, limit, fetchImpl});
  const resolved = resolveProviderIdentities(db, flattened.rows, {provider, season});
  const applied = applyPersonalFoulRows(db, resolved, {provider, observedAt, importedAt, dryRun});
  const after = dryRun ? before : coverageReport(db, {season});
  return {status: 'completed', dryRun, season, provider, gamesConsidered: flattened.games.length, before, applied, after};
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try {
    const season = seasonLabel(args.season || readSport(db, 'basketball').meta.season || '2026/27');
    const now = new Date().toISOString();
    const result = await runBackfill({db, season, provider: args.provider, input: args.input, source: args.input, dryRun: args.dryRun, gameIds: args.gameIds, limit: args.limit, now, observedAt: args.observedAt || now, importedAt: args.importedAt || now});
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } finally { db.close(); }
}

if (require.main === module) {
  loadDotEnv(path.join(__dirname, '..', '.env'));
  main().then(code => { process.exitCode = code; }, error => { process.stderr.write(`PF backfill failed: ${error.message}\n`); process.exitCode = 1; });
}

module.exports = {backfillPersonalFouls: runBackfill, flattenBackfillGames, main, parseArgs, resolveProviderIdentities, runBackfill, seasonLabel};
