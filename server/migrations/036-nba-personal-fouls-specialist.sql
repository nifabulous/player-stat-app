-- Immutable personal-foul specialist forecasts and their settlement revisions.
CREATE TABLE IF NOT EXISTS specialist_forecasts (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  agent_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  forecast_at TEXT NOT NULL,
  data_cutoff TEXT NOT NULL,
  expected_minutes REAL,
  foul_rate_per_minute REAL,
  expected_personal_fouls REAL,
  probabilities_json TEXT NOT NULL,
  opponent_factor REAL,
  injury_status TEXT,
  reason_codes_json TEXT NOT NULL,
  input_evidence_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'settled', 'void', 'corrected')),
  settled_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (agent_run_id, game_id, player_id)
);

CREATE INDEX IF NOT EXISTS specialist_forecasts_lookup_idx
  ON specialist_forecasts (agent_name, sport, season, game_id, player_id, forecast_at DESC);

CREATE TABLE IF NOT EXISTS specialist_forecast_settlements (
  id TEXT PRIMARY KEY,
  forecast_id TEXT NOT NULL REFERENCES specialist_forecasts(id),
  actual_personal_fouls INTEGER,
  actual_played INTEGER,
  settlement_status TEXT NOT NULL CHECK (settlement_status IN ('settled', 'void')),
  source TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  settled_at TEXT NOT NULL,
  UNIQUE (forecast_id, revision),
  CHECK (actual_personal_fouls IS NULL OR actual_personal_fouls >= 0),
  CHECK (actual_played IS NULL OR actual_played IN (0, 1))
);

CREATE INDEX IF NOT EXISTS specialist_forecast_settlements_lookup_idx
  ON specialist_forecast_settlements (forecast_id, revision DESC);

CREATE TABLE IF NOT EXISTS personal_foul_observations (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  provider TEXT NOT NULL,
  source_record_id TEXT,
  personal_fouls INTEGER,
  observed_at TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  source_url TEXT,
  payload_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (game_id, player_id, provider, source_record_id),
  CHECK (personal_fouls IS NULL OR personal_fouls >= 0)
);

CREATE INDEX IF NOT EXISTS personal_foul_observations_game_idx
  ON personal_foul_observations (game_id, player_id, observed_at DESC);
