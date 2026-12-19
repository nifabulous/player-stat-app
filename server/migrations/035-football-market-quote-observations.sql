-- Append-only immutable history for football market quote observations.
-- Preserves every captured price across opening (24h), early movement (6h),
-- team news (1h), confirmed lineups (15m), and closing (5m) windows.
CREATE TABLE IF NOT EXISTS football_market_quote_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  bookmaker TEXT NOT NULL,
  market TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (snapshot IN ('pre_close', 'close')),
  capture_window TEXT CHECK (capture_window IS NULL OR capture_window IN ('t24', 't6', 't1', 't15', 't5', 'closing', 'manual')),
  quote_key TEXT NOT NULL,
  line REAL,
  selection TEXT NOT NULL DEFAULT '',
  odds REAL NOT NULL CHECK (odds > 1),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('match', 'team', 'player')),
  entity_key TEXT NOT NULL DEFAULT '',
  entity_name TEXT,
  specifier TEXT,
  source_market_id TEXT,
  source_outcome_id TEXT,
  source_event_id TEXT,
  captured_at TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  payload_json TEXT,
  UNIQUE (match_id, source, bookmaker, market, snapshot, quote_key, captured_at)
);

CREATE INDEX IF NOT EXISTS football_quote_obs_match_idx
  ON football_market_quote_observations (match_id, market, quote_key, captured_at);
CREATE INDEX IF NOT EXISTS football_quote_obs_window_idx
  ON football_market_quote_observations (match_id, capture_window, captured_at);

CREATE TRIGGER IF NOT EXISTS football_quote_obs_no_update
BEFORE UPDATE ON football_market_quote_observations
BEGIN
  SELECT RAISE(ABORT, 'football_market_quote_observations is immutable');
END;

CREATE TRIGGER IF NOT EXISTS football_quote_obs_no_delete
BEFORE DELETE ON football_market_quote_observations
BEGIN
  SELECT RAISE(ABORT, 'football_market_quote_observations is immutable');
END;
