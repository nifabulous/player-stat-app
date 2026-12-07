'use strict';

const {nameKey, playerNameKeys} = require('./player-names');

// Rookie status is a season-history question, not an age heuristic. A player
// is treated as a rookie when they do not appear in any earlier imported NBA
// season. The status stays unknown when no earlier season is available.
// Kept for callers and tests; the shared key also absorbs O-/O' prefixes and initials.
function normalizePlayerName(value) {
  return nameKey(value);
}

function priorSeasonRows(db, {sport, competition, season}) {
  const currentStart = Number(String(season || '').slice(0, 4));
  if (!Number.isSafeInteger(currentStart)) return [];
  return db.prepare(`SELECT id, season, imported_at AS importedAt FROM historical_datasets
    WHERE sport = ? AND competition = ? ORDER BY season`).all(sport, competition)
    .filter(row => Number(String(row.season).slice(0, 4)) < currentStart);
}

// Historical payloads can be tens of megabytes.  Cache the normalized name
// set per database and import identity; a re-import changes imported_at and
// naturally invalidates only the affected key.
const priorNameCaches = new WeakMap();

function priorPlayerNames(db, {sport = 'basketball', competition = 'NBA', season} = {}) {
  const rows = priorSeasonRows(db, {sport, competition, season});
  // Identity uses only id and import time, so a warm lookup never pulls the dataset bodies out of SQLite.
  const identity = rows.map(row => `${row.id}|${row.season}|${row.importedAt}`).join(';');
  const cacheKey = `${sport}|${competition}|${season}|${identity}`;
  const cache = priorNameCaches.get(db) || new Map();
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const names = new Set();
  const readBody = db.prepare('SELECT data FROM historical_datasets WHERE id = ?');
  for (const row of rows) {
    let body;
    try { body = JSON.parse(readBody.get(row.id)?.data); } catch { continue; }
    const players = body?.dataset?.players || body?.players || [];
    for (const player of players) {
      const name = normalizePlayerName(player.name || player.displayName);
      if (name) names.add(name);
    }
  }
  const result = {names, sourceSeasons: rows.map(row => row.season)};
  cache.set(cacheKey, result);
  // Keep the cache bounded if a long-running process imports many seasons.
  while (cache.size > 12) cache.delete(cache.keys().next().value);
  priorNameCaches.set(db, cache);
  return result;
}

function classifyRookies(db, raw, {sport = raw?.sport, season = raw?.meta?.season} = {}) {
  const players = Array.isArray(raw?.players) ? raw.players : [];
  if (sport !== 'basketball') return new Map(players.map(player => [player.id, {rookie: null, rookieSource: null}]));
  const prior = priorPlayerNames(db, {sport, competition: 'NBA', season});
  if (!prior.sourceSeasons.length) return new Map(players.map(player => [player.id, {rookie: null, rookieSource: null}]));
  // Match on every name the player is known by: display name plus provider aliases
  // ("Airious Bailey" is "Ace Bailey" at ESPN and in hoopR).
  const keysById = playerNameKeys(db, {sport});
  return new Map(players.map(player => {
    const keys = new Set([normalizePlayerName(player.name), ...(keysById.get(player.id) || [])]);
    const known = [...keys].some(key => prior.names.has(key));
    return [player.id, {
      rookie: !known,
      rookieSource: 'historical-nba-seasons',
    }];
  }));
}

module.exports = {normalizePlayerName, priorPlayerNames, classifyRookies};
