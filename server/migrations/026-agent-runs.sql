CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL,
  agent_version TEXT NOT NULL,
  workflow_id TEXT,
  sport TEXT NOT NULL,
  season TEXT NOT NULL,
  scope_json TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'partial', 'blocked', 'failed', 'skipped', 'cancelled')),
  provider TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error_message TEXT,
  result_json TEXT,
  UNIQUE (agent_name, agent_version, input_hash)
);

CREATE INDEX IF NOT EXISTS agent_runs_lookup_idx
  ON agent_runs (agent_name, sport, season, started_at DESC);
