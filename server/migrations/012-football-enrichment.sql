CREATE TABLE IF NOT EXISTS football_match_team_stats (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  team_id TEXT NOT NULL REFERENCES football_teams(id),
  source TEXT NOT NULL,
  shots INTEGER,
  shots_on_target INTEGER,
  corners INTEGER,
  fouls INTEGER,
  yellow_cards INTEGER,
  red_cards INTEGER,
  xg REAL,
  PRIMARY KEY (match_id, team_id, source)
);

CREATE TABLE IF NOT EXISTS football_match_odds (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  bookmaker TEXT NOT NULL,
  market TEXT NOT NULL CHECK (market IN ('1x2', 'ou25', 'ah')),
  snapshot TEXT NOT NULL CHECK (snapshot IN ('pre_close', 'close')),
  line REAL,
  price_home REAL,
  price_draw REAL,
  price_away REAL,
  price_over REAL,
  price_under REAL,
  PRIMARY KEY (match_id, source, bookmaker, market, snapshot)
);

CREATE TABLE IF NOT EXISTS football_player_status_snapshots (
  captured_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source = 'fpl'),
  season_label TEXT NOT NULL,
  source_player_id TEXT NOT NULL,
  player_id TEXT REFERENCES football_players(id),
  team_source_id TEXT,
  status TEXT,
  news TEXT,
  chance_of_playing_next_round INTEGER,
  chance_of_playing_this_round INTEGER,
  PRIMARY KEY (captured_at, source, season_label, source_player_id)
);

CREATE INDEX IF NOT EXISTS football_match_team_stats_match_idx ON football_match_team_stats (match_id, team_id);
CREATE INDEX IF NOT EXISTS football_match_odds_match_idx ON football_match_odds (match_id, source, bookmaker);
CREATE INDEX IF NOT EXISTS football_player_status_player_idx ON football_player_status_snapshots (player_id, captured_at);
