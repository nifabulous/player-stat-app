ALTER TABLE football_matches ADD COLUMN lineups_observed_at TEXT;

CREATE INDEX IF NOT EXISTS football_matches_lineups_observed_idx
  ON football_matches (lineups_source, lineups_observed_at);
