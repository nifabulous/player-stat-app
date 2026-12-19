'use strict';

// imported_at exists only from migration 034; an older database has no such column.
function hasImportedAtColumn(db) {
  return Boolean(db.prepare("SELECT 1 AS found FROM pragma_table_info('football_market_quotes') WHERE name = 'imported_at'").get());
}

function hasObservationsTable(db) {
  return Boolean(db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'football_market_quote_observations'").get());
}

const VALID_CAPTURE_WINDOWS = new Set(['t24', 't6', 't1', 't15', 't5', 'closing', 'manual']);

function normalizeCaptureWindow(value) {
  if (!value) return null;
  const text = String(value).trim().toLowerCase();
  return VALID_CAPTURE_WINDOWS.has(text) ? text : null;
}

function importFootballMarketQuotes(db, {
  matchId,
  source = 'sportybet',
  bookmaker = 'sportybet',
  snapshot = 'pre_close',
  captureWindow = null,
  capturedAt,
  quotes = [],
} = {}) {
  if (!db) throw new Error('db is required');
  if (!matchId) throw new Error('matchId is required');
  if (!Number.isFinite(Date.parse(capturedAt))) throw new Error('capturedAt must be an ISO timestamp');
  if (!['pre_close', 'close'].includes(snapshot)) throw new Error('snapshot must be pre_close or close');
  // The write time comes from the database clock inside the insert, so no caller can set or backdate it.
  const withImportedAt = hasImportedAtColumn(db);
  const withObservations = hasObservationsTable(db);
  const normalizedWindow = normalizeCaptureWindow(captureWindow);
  const insert = db.prepare(`INSERT INTO football_market_quotes
    (match_id, source, bookmaker, market, snapshot, quote_key, line, selection, odds, entity_type, entity_key, entity_name,
     specifier, source_market_id, source_outcome_id, source_event_id, captured_at, payload_json${withImportedAt ? ', imported_at' : ''})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${withImportedAt ? ', ?' : ''})
    ON CONFLICT(match_id, source, bookmaker, market, snapshot, quote_key) DO UPDATE SET line = excluded.line,
      selection = excluded.selection, odds = excluded.odds, entity_type = excluded.entity_type, entity_key = excluded.entity_key,
      entity_name = excluded.entity_name, specifier = excluded.specifier, source_market_id = excluded.source_market_id,
      source_outcome_id = excluded.source_outcome_id, source_event_id = excluded.source_event_id,
      captured_at = excluded.captured_at, payload_json = excluded.payload_json${withImportedAt ? ', imported_at = excluded.imported_at' : ''}
    WHERE excluded.captured_at > football_market_quotes.captured_at`);
  const insertObs = withObservations ? db.prepare(`INSERT OR IGNORE INTO football_market_quote_observations
    (match_id, source, bookmaker, market, snapshot, capture_window, quote_key, line, selection, odds, entity_type,
     entity_key, entity_name, specifier, source_market_id, source_outcome_id, source_event_id, captured_at, imported_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`) : null;
  const timestamp = new Date(capturedAt).toISOString();
  let written = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Capture one database-clock timestamp per batch so paired quotes in the same write share imported_at.
    const dbImportedAt = (withImportedAt || insertObs)
      ? db.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS ts").get().ts
      : null;
    for (const quote of Array.isArray(quotes) ? quotes : []) {
      if (!quote?.market || !quote?.quoteKey || !Number.isFinite(Number(quote.odds)) || Number(quote.odds) <= 1) continue;
      const payloadJson = quote.payload ? JSON.stringify(quote.payload) : null;
      const rowArgs = [matchId, source, bookmaker, quote.market, snapshot, quote.quoteKey, quote.line ?? null, quote.selection || '', Number(quote.odds),
        quote.entityType || 'match', quote.entityKey || '', quote.entityName || null, quote.specifier || null,
        quote.sourceMarketId || null, quote.sourceOutcomeId || null, quote.sourceEventId || null, timestamp,
        payloadJson];
      if (withImportedAt) rowArgs.push(dbImportedAt);
      insert.run(...rowArgs);
      if (insertObs) {
        insertObs.run(matchId, source, bookmaker, quote.market, snapshot, normalizedWindow, quote.quoteKey, quote.line ?? null,
          quote.selection || '', Number(quote.odds), quote.entityType || 'match', quote.entityKey || '',
          quote.entityName || null, quote.specifier || null, quote.sourceMarketId || null, quote.sourceOutcomeId || null,
          quote.sourceEventId || null, timestamp, dbImportedAt, payloadJson);
      }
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

function listFootballQuoteObservations(db, {
  matchId = null, market = null, quoteKey = null, captureWindow = null, bookmaker = null, limit = 500,
} = {}) {
  if (!hasObservationsTable(db)) return [];
  const clauses = [];
  const args = [];
  if (matchId) { clauses.push('match_id = ?'); args.push(matchId); }
  if (market) { clauses.push('market = ?'); args.push(market); }
  if (quoteKey) { clauses.push('quote_key = ?'); args.push(quoteKey); }
  if (captureWindow) { clauses.push('capture_window = ?'); args.push(captureWindow); }
  if (bookmaker) { clauses.push('bookmaker = ?'); args.push(bookmaker); }
  const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 500));
  return db.prepare(`SELECT * FROM (
      SELECT id, match_id AS matchId, source, bookmaker, market, snapshot, capture_window AS captureWindow,
        quote_key AS quoteKey, line, selection, odds, entity_type AS entityType, entity_key AS entityKey,
        entity_name AS entityName, specifier, source_market_id AS sourceMarketId, source_outcome_id AS sourceOutcomeId,
        source_event_id AS sourceEventId, captured_at AS capturedAt, imported_at AS importedAt, payload_json AS payloadJson
      FROM football_market_quote_observations ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
      ORDER BY captured_at DESC, id DESC LIMIT ?
    ) ORDER BY capturedAt ASC, id ASC`).all(...args, safeLimit);
}

module.exports = {
  importFootballMarketQuotes,
  listFootballMarketQuotes,
  listFootballQuoteObservations,
  hasImportedAtColumn,
  hasObservationsTable,
};
