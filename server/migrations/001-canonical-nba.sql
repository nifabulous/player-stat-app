CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS canonical_teams (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  UNIQUE (sport, league, name)
);

CREATE TABLE IF NOT EXISTS team_aliases (
  provider TEXT NOT NULL,
  provider_team_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  source_url TEXT,
  PRIMARY KEY (provider, provider_team_id, season)
);

CREATE TABLE IF NOT EXISTS canonical_players (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  display_name TEXT NOT NULL,
  birth_date TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS player_aliases (
  provider TEXT NOT NULL,
  provider_player_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id),
  provider_name TEXT NOT NULL,
  canonical_team_id TEXT REFERENCES canonical_teams(id),
  resolution TEXT NOT NULL CHECK (resolution IN ('provider-id', 'reviewed', 'name-team', 'unresolved')),
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  source_url TEXT,
  PRIMARY KEY (provider, provider_player_id, season)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  home_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  away_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  home_score REAL,
  away_score REAL,
  selected_source TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (home_team_id <> away_team_id),
  CHECK (home_score IS NULL OR home_score >= 0),
  CHECK (away_score IS NULL OR away_score >= 0)
);

CREATE INDEX IF NOT EXISTS games_lookup_idx ON games (sport, league, season, scheduled_at);

CREATE TABLE IF NOT EXISTS game_sources (
  game_id TEXT NOT NULL REFERENCES games(id),
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  source_url TEXT,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  scheduled_at TEXT NOT NULL,
  home_score REAL,
  away_score REAL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_game_id)
);

CREATE INDEX IF NOT EXISTS game_sources_game_idx ON game_sources (game_id);

CREATE TABLE IF NOT EXISTS game_source_observations (
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  import_run_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  home_score REAL,
  away_score REAL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (provider, provider_game_id, payload_hash)
);

CREATE INDEX IF NOT EXISTS observations_run_idx ON game_source_observations (import_run_id);

CREATE TABLE IF NOT EXISTS player_game_lines (
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  provider TEXT NOT NULL,
  started INTEGER CHECK (started IS NULL OR started IN (0, 1)),
  position TEXT CHECK (position IS NULL OR position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  minutes REAL,
  points REAL,
  counts_json TEXT NOT NULL,
  rating REAL,
  source_url TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (game_id, player_id),
  CHECK (minutes IS NULL OR minutes >= 0),
  CHECK (points IS NULL OR points >= 0)
);

CREATE TABLE IF NOT EXISTS player_positions (
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  season TEXT NOT NULL,
  primary_position TEXT CHECK (primary_position IS NULL OR primary_position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  secondary_position TEXT CHECK (secondary_position IS NULL OR secondary_position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  source TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  source_url TEXT,
  retrieved_at TEXT NOT NULL,
  PRIMARY KEY (player_id, season),
  CHECK (secondary_position IS NULL OR secondary_position <> primary_position)
);

CREATE TABLE IF NOT EXISTS import_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  season TEXT NOT NULL,
  requested_source TEXT NOT NULL,
  selected_source TEXT,
  fallback_from_run_id TEXT REFERENCES import_runs(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'fallback')),
  fixtures_seen INTEGER NOT NULL DEFAULT 0 CHECK (fixtures_seen >= 0),
  final_games_seen INTEGER NOT NULL DEFAULT 0 CHECK (final_games_seen >= 0),
  canonical_games_changed INTEGER NOT NULL DEFAULT 0 CHECK (canonical_games_changed >= 0),
  player_lines_changed INTEGER NOT NULL DEFAULT 0 CHECK (player_lines_changed >= 0),
  aliases_created INTEGER NOT NULL DEFAULT 0 CHECK (aliases_created >= 0),
  unresolved_identities INTEGER NOT NULL DEFAULT 0 CHECK (unresolved_identities >= 0),
  warning_count INTEGER NOT NULL DEFAULT 0 CHECK (warning_count >= 0),
  summary_json TEXT NOT NULL
);
