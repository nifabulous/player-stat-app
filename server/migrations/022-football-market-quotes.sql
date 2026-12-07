CREATE TABLE IF NOT EXISTS football_market_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  bookmaker TEXT NOT NULL,
  market TEXT NOT NULL,
  snapshot TEXT NOT NULL CHECK (snapshot IN ('pre_close', 'close')),
  quote_key TEXT NOT NULL,
  line REAL,
  selection TEXT NOT NULL DEFAULT '',
  odds REAL NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('match', 'team', 'player')),
  entity_key TEXT NOT NULL DEFAULT '',
  entity_name TEXT,
  specifier TEXT,
  source_market_id TEXT,
  source_outcome_id TEXT,
  source_event_id TEXT,
  captured_at TEXT NOT NULL,
  payload_json TEXT,
  UNIQUE (match_id, source, bookmaker, market, snapshot, quote_key)
);

CREATE INDEX IF NOT EXISTS football_market_quotes_match_idx ON football_market_quotes (match_id, market, captured_at);
CREATE INDEX IF NOT EXISTS football_market_quotes_entity_idx ON football_market_quotes (entity_type, entity_key, market, captured_at);
