ALTER TABLE football_matches ADD COLUMN result_observed_at TEXT;

CREATE INDEX IF NOT EXISTS football_matches_result_observed_idx
  ON football_matches (status, result_observed_at);
