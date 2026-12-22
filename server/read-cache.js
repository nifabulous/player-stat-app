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

// maxAgeMs is for payloads that also depend on the clock, such as a cutoff that defaults to now.
function memoByDbVersion(db, key, compute, {maxAgeMs = Infinity} = {}) {
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  const version = dbVersion(db);
  const hit = cache.get(key);
  if (hit && hit.version === version && Date.now() - hit.storedAt < maxAgeMs) {
    // Refresh recency so frequently used payloads survive eviction.
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
  }
  const storedAt = Date.now();
  const value = compute();
  // total_changes() does not go back after a rollback, so a value read inside an open transaction is never kept.
  if (db.isTransaction) return value;
  cache.delete(key);
  cache.set(key, {version, value, storedAt});
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
  return value;
}

// For a payload that also reads a file, which no database version covers.
function clearReadCache(db) {
  caches.delete(db);
}

module.exports = {clearReadCache, memoByDbVersion, dbVersion};
