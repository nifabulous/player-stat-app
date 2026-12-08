ALTER TABLE football_matches ADD COLUMN result_observed_at TEXT;

CREATE INDEX IF NOT EXISTS football_matches_result_observed_idx
  ON football_matches (status, result_observed_at);

UPDATE football_matches
SET result_observed_at = strftime('%Y-%m-%dT%H:%M:%SZ', COALESCE(kickoff_time, match_date || 'T23:59:59.000Z'), '+3 hours')
WHERE status = 'finished' AND result_observed_at IS NULL;
