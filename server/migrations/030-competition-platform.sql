CREATE TABLE IF NOT EXISTS competitions (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL CHECK (sport IN ('football', 'basketball')),
  competition_key TEXT NOT NULL,
  label TEXT NOT NULL,
  aliases_json TEXT NOT NULL,
  season_format TEXT NOT NULL CHECK (season_format IN ('calendar-year', 'split-year')),
  league TEXT NOT NULL,
  priority INTEGER NOT NULL CHECK (priority >= 1),
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (sport, competition_key)
);

CREATE INDEX IF NOT EXISTS competitions_sport_active_idx ON competitions (sport, active, priority, label);

CREATE TABLE IF NOT EXISTS competition_rules (
  competition_id TEXT PRIMARY KEY REFERENCES competitions(id) ON DELETE CASCADE,
  rules_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS competition_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  external_key TEXT,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (competition_id, provider)
);

CREATE INDEX IF NOT EXISTS competition_sources_provider_idx ON competition_sources (provider, active);

CREATE TABLE IF NOT EXISTS competition_capabilities (
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  capability TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('supported', 'partial', 'unavailable')),
  details_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (competition_id, capability)
);

CREATE TABLE IF NOT EXISTS competition_model_config (
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  model_version TEXT NOT NULL,
  config_json TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (competition_id, model_name, model_version)
);

CREATE TABLE IF NOT EXISTS competition_data_health (
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  season TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'partial', 'blocked', 'unknown')),
  coverage_json TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (competition_id, season)
);

CREATE INDEX IF NOT EXISTS competition_data_health_status_idx ON competition_data_health (status, checked_at DESC);

CREATE TABLE IF NOT EXISTS competition_market_coverage (
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  season TEXT NOT NULL,
  market TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('available', 'partial', 'unavailable')),
  rows_count INTEGER NOT NULL CHECK (rows_count >= 0),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (competition_id, season, market, provider)
);

CREATE TABLE IF NOT EXISTS player_workload (
  player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  competition_id TEXT NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  season TEXT NOT NULL,
  games INTEGER NOT NULL CHECK (games >= 0),
  minutes REAL,
  last_3_days_minutes REAL,
  last_7_days_minutes REAL,
  last_14_days_minutes REAL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (player_id, competition_id, season)
);

CREATE INDEX IF NOT EXISTS player_workload_competition_idx ON player_workload (competition_id, season, updated_at DESC);
