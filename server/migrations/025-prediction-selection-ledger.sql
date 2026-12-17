CREATE TABLE IF NOT EXISTS prediction_selections (
  id TEXT PRIMARY KEY,
  selection_key TEXT NOT NULL UNIQUE,
  prediction_id TEXT NOT NULL REFERENCES player_predictions(id),
  run_id TEXT NOT NULL REFERENCES prediction_runs(id),
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT REFERENCES canonical_players(id),
  provider TEXT NOT NULL,
  quote_captured_at TEXT NOT NULL,
  market TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('over', 'under', 'home', 'away', 'draw', 'yes', 'no')),
  line REAL NOT NULL,
  odds REAL NOT NULL CHECK (odds > 1),
  model_probability REAL CHECK (model_probability IS NULL OR (model_probability >= 0 AND model_probability <= 1)),
  edge REAL,
  expected_value REAL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS prediction_selections_run_idx
  ON prediction_selections (run_id, game_id, player_id, market);

CREATE TABLE IF NOT EXISTS prediction_selection_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  selection_id TEXT NOT NULL REFERENCES prediction_selections(id),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  status TEXT NOT NULL CHECK (status IN ('won', 'lost', 'push', 'void')),
  actual_value REAL,
  payout REAL,
  profit REAL,
  graded_at TEXT NOT NULL,
  source TEXT,
  notes TEXT,
  payload_json TEXT NOT NULL,
  UNIQUE (selection_id, revision)
);

CREATE INDEX IF NOT EXISTS prediction_selection_results_lookup_idx
  ON prediction_selection_results (selection_id, revision DESC);

CREATE TABLE IF NOT EXISTS backtest_runs (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  model_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  config_json TEXT NOT NULL,
  summary_json TEXT
);

CREATE INDEX IF NOT EXISTS backtest_runs_lookup_idx
  ON backtest_runs (sport, season, started_at DESC, id DESC);
