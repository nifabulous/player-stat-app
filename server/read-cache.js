'use strict';

// Read-model cache for expensive, read-only API payloads.
//
// The key includes a database version made of two SQLite counters:
// - PRAGMA data_version changes when another connection (the daily import, a
//   manual predict run) commits to the file.
// - total_changes() counts rows this connection has written itself.
// Either moving means the cached payload may be stale, so the entry is
// recomputed. Nothing is served after a write it has not seen.
const MAX_ENTRIES = 64;
const caches = new WeakMap();

function dbVersion(db) {
  const external = db.prepare('PRAGMA data_version').get().data_version;
  const own = db.prepare('SELECT total_changes() AS n').get().n;
  return `${external}|${own}`;
}

function memoByDbVersion(db, key, compute) {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  const version = dbVersion(db);
  const hit = cache.get(key);
  if (hit && hit.version === version) {
    // Refresh recency so frequently used payloads survive eviction.
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
  }
  const value = compute();
  cache.delete(key);
  cache.set(key, {version, value});
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return value;
}

module.exports = {memoByDbVersion, dbVersion};
