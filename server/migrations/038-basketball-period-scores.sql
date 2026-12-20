CREATE TABLE IF NOT EXISTS basketball_period_scores (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  period_key TEXT NOT NULL,
  period_index INTEGER NOT NULL CHECK (period_index >= 1),
  period_type TEXT NOT NULL CHECK (period_type IN ('quarter', 'overtime', 'period')),
  home_points REAL NOT NULL CHECK (home_points >= 0),
  away_points REAL NOT NULL CHECK (away_points >= 0),
  source_url TEXT,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (game_id, provider, period_key)
);

CREATE INDEX IF NOT EXISTS basketball_period_scores_game_idx
  ON basketball_period_scores (game_id, period_index, provider);
