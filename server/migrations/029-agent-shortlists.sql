CREATE TABLE IF NOT EXISTS agent_shortlists (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  prediction_run_id TEXT REFERENCES prediction_runs(id),
  captured_at TEXT NOT NULL,
  selection_count INTEGER NOT NULL CHECK (selection_count >= 0),
  selection_ids_json TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  content_hash TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS agent_shortlists_lookup_idx
  ON agent_shortlists (prediction_run_id, captured_at DESC);
