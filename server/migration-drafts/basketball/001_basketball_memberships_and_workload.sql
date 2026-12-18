-- Migration draft for B04/B05: Cross-competition basketball club, membership, and workload tables.
-- Staged for coordinated numbering by ChatGPT (platform owner).

CREATE TABLE IF NOT EXISTS basketball_clubs (
  id TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  country TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_basketball_clubs_norm
  ON basketball_clubs (normalized_name, country);

CREATE TABLE IF NOT EXISTS basketball_club_teams (
  canonical_team_id TEXT PRIMARY KEY REFERENCES canonical_teams(id) ON DELETE CASCADE,
  club_id TEXT NOT NULL REFERENCES basketball_clubs(id) ON DELETE CASCADE,
  competition_id TEXT NOT NULL,
  league TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_basketball_club_teams_club
  ON basketball_club_teams (club_id, competition_id);

CREATE TABLE IF NOT EXISTS basketball_competition_memberships (
  id TEXT PRIMARY KEY,
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  club_id TEXT REFERENCES basketball_clubs(id) ON DELETE SET NULL,
  canonical_team_id TEXT NOT NULL REFERENCES canonical_teams(id) ON DELETE CASCADE,
  competition_id TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_basketball_memberships_player_dates
  ON basketball_competition_memberships (canonical_player_id, effective_from, effective_to);

CREATE INDEX IF NOT EXISTS idx_basketball_memberships_club_season
  ON basketball_competition_memberships (club_id, competition_id, season);

CREATE TABLE IF NOT EXISTS basketball_player_workload (
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  as_of_date TEXT NOT NULL,
  minutes_3d REAL NOT NULL DEFAULT 0,
  minutes_7d REAL NOT NULL DEFAULT 0,
  minutes_14d REAL NOT NULL DEFAULT 0,
  appearances_7d INTEGER NOT NULL DEFAULT 0,
  appearances_14d INTEGER NOT NULL DEFAULT 0,
  days_since_last_game INTEGER,
  consecutive_games INTEGER NOT NULL DEFAULT 0,
  overtime_games_14d INTEGER NOT NULL DEFAULT 0,
  computed_at TEXT NOT NULL,
  PRIMARY KEY (canonical_player_id, as_of_date)
);

CREATE TABLE IF NOT EXISTS basketball_player_alias_observations (
  provider TEXT NOT NULL,
  provider_player_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  knowledge_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_player_id, season)
);

CREATE TABLE IF NOT EXISTS basketball_player_birth_dates (
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  birth_date TEXT NOT NULL,
  knowledge_at TEXT NOT NULL,
  PRIMARY KEY (canonical_player_id, birth_date)
);

CREATE TABLE IF NOT EXISTS basketball_player_name_index (
  canonical_player_id TEXT PRIMARY KEY REFERENCES canonical_players(id) ON DELETE CASCADE,
  normalized_name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_basketball_player_name_index_norm
  ON basketball_player_name_index (normalized_name);
