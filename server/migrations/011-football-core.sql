CREATE TABLE IF NOT EXISTS football_competitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('league', 'cup', 'international'))
);

CREATE TABLE IF NOT EXISTS football_seasons (
  id INTEGER PRIMARY KEY CHECK (id >= 1000001),
  competition_id TEXT NOT NULL REFERENCES football_competitions(id),
  label TEXT NOT NULL,
  season_format TEXT NOT NULL CHECK (season_format IN ('split', 'calendar')),
  start_date TEXT,
  end_date TEXT,
  UNIQUE (competition_id, label)
);

CREATE TABLE IF NOT EXISTS football_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT
);

CREATE TABLE IF NOT EXISTS football_players (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  birth_date TEXT CHECK (birth_date IS NULL OR birth_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

CREATE TABLE IF NOT EXISTS football_source_ids (
  source TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('team', 'player')),
  source_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('exact', 'birth_date', 'anchored', 'name', 'manual')),
  source_name TEXT,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (source, kind, source_id)
);

CREATE TABLE IF NOT EXISTS football_team_aliases (
  competition_id TEXT NOT NULL REFERENCES football_competitions(id),
  source TEXT NOT NULL,
  source_team_id TEXT NOT NULL,
  entity_team_id TEXT NOT NULL REFERENCES football_teams(id),
  confidence TEXT NOT NULL CHECK (confidence IN ('exact', 'anchored', 'name', 'manual')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (competition_id, source, source_team_id)
);

CREATE TABLE IF NOT EXISTS football_matches (
  id TEXT PRIMARY KEY,
  season_id INTEGER NOT NULL REFERENCES football_seasons(id),
  match_date TEXT NOT NULL CHECK (match_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kickoff_time TEXT,
  home_team_id TEXT NOT NULL REFERENCES football_teams(id),
  away_team_id TEXT NOT NULL REFERENCES football_teams(id),
  neutral_venue INTEGER NOT NULL DEFAULT 0 CHECK (neutral_venue IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled')),
  home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
  away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
  score_source TEXT,
  lines_source TEXT,
  lineups_source TEXT,
  CHECK (home_team_id <> away_team_id)
);

CREATE TABLE IF NOT EXISTS football_source_matches (
  source TEXT NOT NULL,
  source_match_id TEXT NOT NULL,
  match_id TEXT REFERENCES football_matches(id),
  previous_match_id TEXT REFERENCES football_matches(id),
  season_id INTEGER NOT NULL REFERENCES football_seasons(id),
  season_label TEXT NOT NULL,
  match_date TEXT NOT NULL CHECK (match_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kickoff_time TEXT,
  home_source_team_id TEXT NOT NULL,
  away_source_team_id TEXT NOT NULL,
  home_source_team_name TEXT NOT NULL,
  away_source_team_name TEXT NOT NULL,
  neutral_venue INTEGER NOT NULL DEFAULT 0 CHECK (neutral_venue IN (0, 1)),
  home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
  away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled')),
  source_url TEXT,
  PRIMARY KEY (source, source_match_id),
  CHECK (home_source_team_id <> away_source_team_id)
);

CREATE TABLE IF NOT EXISTS football_player_lines (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  source_player_id TEXT NOT NULL,
  player_id TEXT NOT NULL REFERENCES football_players(id),
  source_team_id TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES football_teams(id),
  position TEXT,
  minutes REAL NOT NULL CHECK (minutes >= 0),
  goals INTEGER,
  own_goals INTEGER,
  assists INTEGER,
  shots INTEGER,
  shots_on_target INTEGER,
  shots_outside_box INTEGER,
  key_passes INTEGER,
  passes INTEGER,
  passes_completed INTEGER,
  tackles INTEGER,
  interceptions INTEGER,
  aerials_attempted INTEGER,
  aerials_won INTEGER,
  fouls INTEGER,
  offsides INTEGER,
  yellow_cards INTEGER,
  red_cards INTEGER,
  xg REAL,
  xa REAL,
  shots_on_target_faced INTEGER,
  xgot_faced REAL,
  saves INTEGER,
  rating REAL,
  age_days INTEGER,
  PRIMARY KEY (match_id, source, source_player_id)
);

CREATE TABLE IF NOT EXISTS football_lineups (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  source_player_id TEXT NOT NULL,
  player_id TEXT NOT NULL REFERENCES football_players(id),
  source_team_id TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES football_teams(id),
  role TEXT NOT NULL CHECK (role IN ('starter', 'sub_used', 'sub_unused')),
  PRIMARY KEY (match_id, source, source_player_id)
);

CREATE TABLE IF NOT EXISTS football_import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  competition_id TEXT,
  season_label TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'stopped')),
  matches_written INTEGER NOT NULL DEFAULT 0,
  lines_written INTEGER NOT NULL DEFAULT 0,
  lineups_written INTEGER NOT NULL DEFAULT 0,
  last_source_match_id TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS football_blob_migrations (
  blob_id INTEGER PRIMARY KEY,
  season_id INTEGER REFERENCES football_seasons(id),
  replaced_by TEXT NOT NULL CHECK (replaced_by IN ('migration', 'fbref-parquet', 'statsbomb-reimport')),
  parity_status TEXT NOT NULL CHECK (parity_status IN ('pending', 'passed', 'failed')),
  checked_at TEXT
);

CREATE INDEX IF NOT EXISTS football_matches_season_idx ON football_matches (season_id, match_date);
CREATE INDEX IF NOT EXISTS football_matches_home_idx ON football_matches (home_team_id, match_date);
CREATE INDEX IF NOT EXISTS football_matches_away_idx ON football_matches (away_team_id, match_date);
CREATE INDEX IF NOT EXISTS football_source_matches_season_idx ON football_source_matches (season_id, source);
CREATE INDEX IF NOT EXISTS football_source_matches_match_idx ON football_source_matches (match_id);
CREATE INDEX IF NOT EXISTS football_player_lines_player_idx ON football_player_lines (player_id, match_id);
CREATE INDEX IF NOT EXISTS football_player_lines_team_idx ON football_player_lines (team_id, match_id);
CREATE INDEX IF NOT EXISTS football_lineups_player_idx ON football_lineups (player_id);
CREATE INDEX IF NOT EXISTS football_source_ids_entity_idx ON football_source_ids (kind, entity_id);
CREATE INDEX IF NOT EXISTS football_team_aliases_entity_idx ON football_team_aliases (entity_team_id, competition_id);
