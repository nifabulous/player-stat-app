CREATE TABLE IF NOT EXISTS player_injury_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_injury_id TEXT NOT NULL,
  provider_player_id TEXT NOT NULL,
  provider_team_id TEXT,
  canonical_player_id TEXT REFERENCES canonical_players(id),
  canonical_team_id TEXT REFERENCES canonical_teams(id),
  player_name TEXT NOT NULL,
  team_name TEXT,
  reported_status TEXT NOT NULL CHECK (reported_status IN ('out', 'day-to-day', 'questionable', 'doubtful', 'probable', 'available', 'unknown')),
  availability_status TEXT NOT NULL CHECK (availability_status IN ('available', 'questionable', 'out', 'unknown')),
  injury_date TEXT,
  short_comment TEXT,
  long_comment TEXT,
  detail TEXT,
  return_date TEXT,
  source_url TEXT,
  observed_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  UNIQUE (provider, provider_injury_id, observed_at)
);

CREATE INDEX IF NOT EXISTS injury_reports_lookup_idx
  ON player_injury_reports (sport, league, season, observed_at, availability_status);
