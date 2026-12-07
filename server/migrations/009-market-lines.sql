CREATE TABLE IF NOT EXISTS market_lines (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT REFERENCES canonical_players(id),
  team_id TEXT REFERENCES canonical_teams(id),
  market TEXT NOT NULL,
  selection TEXT,
  line REAL,
  odds REAL,
  over_odds REAL,
  under_odds REAL,
  source_url TEXT,
  payload_json TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  CHECK (player_id IS NOT NULL OR team_id IS NOT NULL OR selection IS NOT NULL),
  CHECK (line IS NULL OR line >= 0),
  CHECK (odds IS NULL OR odds > 1),
  CHECK (over_odds IS NULL OR over_odds > 1),
  CHECK (under_odds IS NULL OR under_odds > 1),
  UNIQUE (provider, captured_at, game_id, player_id, team_id, market, selection, line)
);

CREATE INDEX IF NOT EXISTS market_lines_lookup_idx
  ON market_lines (game_id, player_id, team_id, market, captured_at);

