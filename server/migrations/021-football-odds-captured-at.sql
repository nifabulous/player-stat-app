ALTER TABLE football_match_odds ADD COLUMN captured_at TEXT;
CREATE INDEX IF NOT EXISTS football_match_odds_captured_idx ON football_match_odds (match_id, captured_at);
