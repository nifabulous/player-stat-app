#!/usr/bin/env node
'use strict';

const {refreshPreferredNames} = require('./player-names');
const path = require('node:path');
const {openDb, replaceSport} = require('./db');
const {buildLiveDataset} = require('./aggregate');
const {loadDotEnv} = require('./env');

const DEFAULT_DB = path.join(__dirname, '..', 'data', 'app.db');

function buildCanonicalSeasonDataset(db, {season, now = new Date().toISOString()} = {}) {
  const teams = db.prepare(`SELECT t.id, t.name,
      (SELECT tl.logo_url FROM team_logos tl WHERE tl.team_id = t.id ORDER BY CASE tl.provider WHEN 'espn' THEN 0 ELSE 1 END, tl.captured_at DESC LIMIT 1) AS logoUrl
    FROM canonical_teams t WHERE t.sport = 'basketball' AND t.league = 'NBA' ORDER BY t.name`).all();
  const games = db.prepare("SELECT id, scheduled_at AS scheduledAt, home_team_id AS homeTeamId, away_team_id AS awayTeamId FROM games WHERE sport = 'basketball' AND league = 'NBA' AND season = ? AND status = 'final' ORDER BY scheduled_at, id").all(season);
  const lines = db.prepare(`SELECT l.game_id AS gameId, l.player_id AS playerId, COALESCE(p.preferred_name, p.display_name) AS name, l.team_id AS teamId,
      COALESCE(pp.primary_position, l.position) AS position, l.minutes, l.points,
      l.counts_json AS counts, l.rating, l.source_url AS sourceUrl
    FROM player_game_lines l
    JOIN games g ON g.id = l.game_id
    JOIN canonical_players p ON p.id = l.player_id
    LEFT JOIN player_positions pp ON pp.player_id = l.player_id AND pp.season = g.season
    WHERE g.sport = 'basketball' AND g.league = 'NBA' AND g.season = ? AND g.status = 'final'
      -- A did-not-play line is availability evidence, not a game played. Counting it would add a game
      -- and, because its shooting counts are empty, blank the player's season shooting totals.
      AND l.played = 1
    ORDER BY l.game_id, l.player_id`).all(season);
  const byGame = new Map();
  for (const line of lines) {
    if (!byGame.has(line.gameId)) byGame.set(line.gameId, []);
    byGame.get(line.gameId).push({playerId: line.playerId, name: line.name || line.playerId, teamId: line.teamId, pos: line.position, rating: line.rating, points: line.points, counts: JSON.parse(line.counts), sourceUrl: line.sourceUrl});
  }
  const matches = games.map(game => ({id: game.id, date: game.scheduledAt, teams: [game.homeTeamId, game.awayTeamId], lines: byGame.get(game.id) || []})).filter(match => match.lines.length > 0);
  const ages = {};
  const snapshot = db.prepare("SELECT data FROM historical_datasets WHERE sport = 'basketball' AND source = 'flashscore-web' AND season = ? ORDER BY id DESC LIMIT 1").get(season);
  if (snapshot) {
    const players = JSON.parse(snapshot.data).dataset?.players || [];
    for (const player of players) {
      if (player.age === null || player.age === undefined) continue;
      const alias = db.prepare('SELECT canonical_player_id AS id FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?').get('flashscore-web', player.id, season);
      if (alias) ages[alias.id] = player.age;
    }
  }
  const data = buildLiveDataset({sport: 'basketball', source: 'canonical', season, teams, matches, ages, finishedMatches: games.length, syncedAt: now});
  const roster = db.prepare(`SELECT p.id, COALESCE(p.preferred_name, p.display_name) AS name, a.canonical_team_id AS teamId, pp.primary_position AS pos
      FROM canonical_players p
      JOIN player_positions pp ON pp.player_id = p.id AND pp.season = ?
      JOIN player_aliases a ON a.canonical_player_id = p.id AND a.season = ? AND a.provider = 'basketball-reference'
      JOIN canonical_teams t ON t.id = a.canonical_team_id
      WHERE p.sport = 'basketball'
      GROUP BY p.id, p.display_name, p.preferred_name, a.canonical_team_id, pp.primary_position`).all(season, season);
  const present = new Set(data.players.map(player => player.id));
  for (const player of roster) {
    if (present.has(player.id)) continue;
    data.players.push({id: player.id, name: player.name, teamId: player.teamId, pos: player.pos || 'UN', age: null, form: null, trend: null, trendName: null});
  }
  data.players = data.players.map(player => ({...player, pos: player.pos || 'UN'}));
  return data;
}

function rebuildCurrentBasketballDataset(db, {season, now = new Date().toISOString(), withinTransaction = false} = {}) {
  // Public names (ESPN's "OG Anunoby" over Flashscore's "Ogugua Anunoby-OG") are refreshed first so the read model shows them.
  refreshPreferredNames(db, {season});
  const data = buildCanonicalSeasonDataset(db, {season, now});
  if (!data || data.coverage.matches === 0) return null;
  return replaceSport(db, 'basketball', data, {transaction: !withinTransaction});
}

function main(argv = process.argv.slice(2), env = process.env) {
  const season = argv.find(arg => /^\d{4}(?:\/\d{2})?$/.test(arg)) || env.PSL_BASKETBALL_SEASON || '2026/27';
  const db = openDb(env.PSL_DB || DEFAULT_DB);
  try { const result = rebuildCurrentBasketballDataset(db, {season, now: new Date().toISOString()}); process.stdout.write(`${JSON.stringify(result)}\n`); return result; }
  finally { db.close(); }
}

if (require.main === module) { loadDotEnv(path.join(__dirname, '..', '.env')); try { main(); } catch (error) { process.stderr.write(`Basketball rebuild failed: ${error.message}\n`); process.exitCode = 1; } }

module.exports = {buildCanonicalSeasonDataset, rebuildCurrentBasketballDataset, main};
