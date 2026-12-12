'use strict';

// One archived event per file. A single book and timestamp keep imports atomic.
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {importMarketLines} = require('./market-lines');
const {gameRows, matchGame} = require('./providers/odds-api');

const markets = new Map(Object.entries({
  player_points: 'points', player_assists: 'assists', player_rebounds: 'rebounds',
  player_threes: 'threes', player_blocks: 'blocks', player_steals: 'steals',
  player_turnovers: 'turnovers', player_points_rebounds_assists: 'pra',
  player_points_rebounds: 'pointsRebounds', player_rebounds_assists: 'assistsRebounds',
  player_blocks_steals: 'stealsBlocks',
}));

function nameKey(name) {
  return String(name || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function historicalProps(db, envelope, {season, book, apply = false}) {
  const event = envelope?.data;
  if (!event || event.sport_key !== 'basketball_nba' || (event.oddsFormat && event.oddsFormat !== 'decimal')
    || !Array.isArray(event.bookmakers)) {
    throw new Error('Expected a historical NBA event with decimal prices');
  }
  if (!/^[a-z0-9_-]{1,60}$/.test(book || '')) throw new Error('Provide one bookmaker key');
  const books = event.bookmakers.filter(b => b?.key === book);
  if (books.length !== 1) throw new Error('Expected one matching bookmaker');
  if (!Array.isArray(books[0].markets)) throw new Error('Historical bookmaker markets must be an array');
  const matches = gameRows(db, season).filter(g => matchGame(event, [g]));
  if (matches.length !== 1) throw new Error('Expected one matching NBA game');
  const [game] = matches;
  const capture = Date.parse(envelope.timestamp);
  if (!(capture < Math.min(Date.parse(game.scheduledAt), Date.parse(event.commence_time), Date.now()))) {
    throw new Error('Snapshot must precede both game start times and the import');
  }
  const roster = db.prepare(`SELECT id, preferred_name, display_name FROM canonical_players
    WHERE id IN (SELECT player_id FROM player_game_lines WHERE game_id = ?
    UNION SELECT player_id FROM player_predictions WHERE game_id = ?)`).all(game.gameId, game.gameId);
  const players = new Map();
  for (const player of roster) {
    for (const key of [nameKey(player.preferred_name), nameKey(player.display_name)].filter(Boolean)) {
      if (!players.has(key)) players.set(key, new Set());
      players.get(key).add(player.id);
    }
  }
  const pairs = new Map();
  let skippedOutcomes = 0;
  for (const source of books[0].markets) {
    const outcomes = Array.isArray(source?.outcomes) ? source.outcomes : [];
    const market = markets.get(source?.key);
    const updated = source?.last_update || books[0].last_update;
    if (!market || (updated && !(Date.parse(updated) <= capture))) {
      skippedOutcomes += outcomes.length;
      continue;
    }
    for (const outcome of outcomes) {
      const {description, point, price, name} = outcome || {};
      const ids = players.get(nameKey(description));
      if (ids?.size !== 1 || !Number.isFinite(point) || point < 0 || !Number.isFinite(price)
        || price <= 1 || !['Over','Under'].includes(name)) { skippedOutcomes++; continue; }
      const [playerId] = ids;
      const key = JSON.stringify([playerId, market, point]);
      const pair = pairs.get(key) || {gameId: game.gameId, playerId, market, line: point};
      const field = name === 'Over' ? 'overOdds' : 'underOdds';
      if (pair[field] != null && pair[field] !== price) throw new Error('Conflicting prices in snapshot');
      pair[field] = price;
      pairs.set(key, pair);
    }
  }
  const rows = [...pairs.values()].filter(row => row.overOdds && row.underOdds);
  const provider = 'odds-api-' + book;
  const capturedAt = new Date(capture).toISOString();
  const before = db.prepare('SELECT total_changes() AS n').get().n;
  if (apply && rows.length) importMarketLines(db, {provider, capturedAt, rows});
  return {gameId: game.gameId, provider, capturedAt, dryRun: !apply, matched: rows.length,
    skippedOutcomes, incompletePairs: pairs.size - rows.length,
    inserted: db.prepare('SELECT total_changes() AS n').get().n - before};
}

if (require.main === module) {
  const [file, book, flag, ...extra] = process.argv.slice(2);
  if (!file || !book || (flag && flag !== '--apply') || extra.length) {
    throw new Error('Usage: npm run props:history -- snapshot.json bookmaker [--apply]');
  }
  const db = new DatabaseSync(process.env.PSL_DB || path.join(__dirname, '../data/app.db'), {readOnly: flag !== '--apply'});
  try {
    console.log(JSON.stringify(historicalProps(db, JSON.parse(fs.readFileSync(file, 'utf8')),
      {book, season: process.env.PSL_BASKETBALL_SEASON || '2026/27', apply: flag === '--apply'})));
  } finally { db.close(); }
}

module.exports = {historicalProps};
