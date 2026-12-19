'use strict';

// imported_at exists only after the platform workstream applies the football migration draft 002.
function hasImportedAtColumn(db) {
  return Boolean(db.prepare("SELECT 1 AS found FROM pragma_table_info('football_market_quotes') WHERE name = 'imported_at'").get());
}

function importFootballMarketQuotes(db, {
  matchId,
  source = 'sportybet',
  bookmaker = 'sportybet',
  snapshot = 'pre_close',
  capturedAt,
  quotes = [],
  // Wall-clock write time, recorded only once the imported_at migration draft is applied. Tests may fix it.
  importedAt = new Date().toISOString(),
} = {}) {
  if (!db) throw new Error('db is required');
  if (!matchId) throw new Error('matchId is required');
  if (!Number.isFinite(Date.parse(capturedAt))) throw new Error('capturedAt must be an ISO timestamp');
  if (!['pre_close', 'close'].includes(snapshot)) throw new Error('snapshot must be pre_close or close');
  if (!Number.isFinite(Date.parse(importedAt))) throw new Error('importedAt must be an ISO timestamp');
  const withImportedAt = hasImportedAtColumn(db);
  const insert = db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name,
     specifier, source_market_id, source_outcome_id, source_event_id, captured_at, payload_json${withImportedAt ? ', imported_at' : ''})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${withImportedAt ? ', ?' : ''})
    ON CONFLICT(match_id, source, bookmaker, market, snapshot, quote_key) DO UPDATE SET line = excluded.line,
      selection = excluded.selection, odds = excluded.odds, entity_type = excluded.entity_type, entity_key = excluded.entity_key,
      entity_name = excluded.entity_name, specifier = excluded.specifier, source_market_id = excluded.source_market_id,
      source_outcome_id = excluded.source_outcome_id, source_event_id = excluded.source_event_id,
      captured_at = excluded.captured_at, payload_json = excluded.payload_json${withImportedAt ? ', imported_at = excluded.imported_at' : ''}`);
  const imported = new Date(importedAt).toISOString();
  const timestamp = new Date(capturedAt).toISOString();
  let written = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const quote of Array.isArray(quotes) ? quotes : []) {
      if (!quote?.market || !quote?.quoteKey || !Number.isFinite(Number(quote.odds)) || Number(quote.odds) <= 1) continue;
      insert.run(matchId, source, bookmaker, quote.market, snapshot, quote.quoteKey, quote.line ?? null, quote.selection || '', Number(quote.odds),
        quote.entityType || 'match', quote.entityKey || '', quote.entityName || null, quote.specifier || null,
        quote.sourceMarketId || null, quote.sourceOutcomeId || null, quote.sourceEventId || null, timestamp,
        quote.payload ? JSON.stringify(quote.payload) : null, ...(withImportedAt ? [imported] : []));
      written += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return written;
}

function listFootballMarketQuotes(db, {matchId = null, market = null, entityType = null, entityKey = null, bookmaker = null, limit = 500} = {}) {
  const clauses = [];
  const args = [];
  if (matchId) { clauses.push('match_id = ?'); args.push(matchId); }
  if (market) { clauses.push('market = ?'); args.push(market); }
  if (entityType) { clauses.push('entity_type = ?'); args.push(entityType); }
  if (entityKey) { clauses.push('entity_key = ?'); args.push(entityKey); }
  if (bookmaker) { clauses.push('bookmaker = ?'); args.push(bookmaker); }
  const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 500));
  return db.prepare(`SELECT id, match_id AS matchId, source, bookmaker, market, snapshot, quote_key AS quoteKey,
      line, selection, odds, entity_type AS entityType, entity_key AS entityKey, entity_name AS entityName,
      specifier, source_market_id AS sourceMarketId, source_outcome_id AS sourceOutcomeId,
      source_event_id AS sourceEventId, captured_at AS capturedAt, payload_json AS payloadJson
    FROM football_market_quotes ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY captured_at DESC, id DESC LIMIT ?`).all(...args, safeLimit);
}

module.exports = {importFootballMarketQuotes, listFootballMarketQuotes, hasImportedAtColumn};
