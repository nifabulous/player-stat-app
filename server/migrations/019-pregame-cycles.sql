CREATE TABLE IF NOT EXISTS pregame_cycles (
  cycle_key TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  season TEXT NOT NULL,
  game_ids_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'completed-with-warnings')),
  result_json TEXT
);

CREATE INDEX IF NOT EXISTS pregame_cycles_status_idx
  ON pregame_cycles (status, started_at);
