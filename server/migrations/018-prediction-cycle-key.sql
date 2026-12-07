ALTER TABLE prediction_runs ADD COLUMN cycle_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS prediction_runs_cycle_key_idx
  ON prediction_runs (sport, season, cycle_key)
  WHERE cycle_key IS NOT NULL;
