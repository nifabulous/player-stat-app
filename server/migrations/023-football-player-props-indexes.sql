CREATE INDEX IF NOT EXISTS football_market_quotes_type_match_cap_idx
  ON football_market_quotes (entity_type, match_id, captured_at);
