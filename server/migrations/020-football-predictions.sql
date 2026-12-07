CREATE TABLE IF NOT EXISTS football_prediction_runs (
  id TEXT PRIMARY KEY,
  competition_id TEXT NOT NULL REFERENCES football_competitions(id),
  season_label TEXT NOT NULL,
  model_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  cutoff_at TEXT NOT NULL,
  horizon INTEGER NOT NULL CHECK (horizon > 0),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  config_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS football_predictions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES football_prediction_runs(id),
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  generated_at TEXT NOT NULL,
  cutoff_at TEXT NOT NULL,
  feature_json TEXT NOT NULL,
  forecast_json TEXT NOT NULL,
  market_json TEXT NOT NULL DEFAULT '{}',
  actual_json TEXT,
  settled_at TEXT,
  UNIQUE (run_id, match_id)
);

CREATE INDEX IF NOT EXISTS football_predictions_match_idx ON football_predictions (match_id, cutoff_at);
CREATE INDEX IF NOT EXISTS football_predictions_run_idx ON football_predictions (run_id);
