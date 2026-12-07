CREATE TABLE IF NOT EXISTS prediction_runs (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  model_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 2),
  generated_at TEXT NOT NULL,
  cutoff_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  config_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS prediction_runs_lookup_idx
  ON prediction_runs (sport, league, season, generated_at);

CREATE TABLE IF NOT EXISTS player_availability_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  status TEXT NOT NULL CHECK (status IN ('available', 'questionable', 'out', 'unknown')),
  expected_role TEXT,
  starter_status TEXT CHECK (starter_status IS NULL OR starter_status IN ('confirmed', 'projected', 'not_expected', 'unknown')),
  source TEXT NOT NULL,
  source_url TEXT,
  observed_at TEXT NOT NULL,
  confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  payload_json TEXT NOT NULL,
  UNIQUE (game_id, player_id, source, observed_at)
);

CREATE INDEX IF NOT EXISTS availability_lookup_idx
  ON player_availability_evidence (game_id, player_id, observed_at);

CREATE TABLE IF NOT EXISTS player_predictions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES prediction_runs(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  generated_at TEXT NOT NULL,
  cutoff_at TEXT NOT NULL,
  feature_snapshot_json TEXT NOT NULL,
  minutes_json TEXT NOT NULL,
  production_json TEXT NOT NULL,
  probabilities_json TEXT NOT NULL,
  actual_json TEXT,
  actual_recorded_at TEXT,
  UNIQUE (run_id, game_id, player_id)
);

CREATE INDEX IF NOT EXISTS player_predictions_game_idx
  ON player_predictions (game_id, player_id, generated_at);

CREATE INDEX IF NOT EXISTS player_predictions_run_idx
  ON player_predictions (run_id);
