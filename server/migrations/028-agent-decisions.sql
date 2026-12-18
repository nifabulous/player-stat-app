CREATE TABLE IF NOT EXISTS agent_decisions (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  selection_id TEXT NOT NULL REFERENCES prediction_selections(id),
  decision TEXT NOT NULL CHECK (decision IN ('supported', 'uncertain', 'wait', 'unsupported')),
  reason_codes_json TEXT NOT NULL,
  supporting_evidence_json TEXT NOT NULL,
  opposing_evidence_json TEXT NOT NULL,
  decision_version TEXT NOT NULL,
  supersedes_id TEXT REFERENCES agent_decisions(id),
  decided_at TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  UNIQUE (agent_run_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS agent_decisions_selection_idx
  ON agent_decisions (selection_id, decided_at DESC);

CREATE INDEX IF NOT EXISTS agent_decisions_run_idx
  ON agent_decisions (agent_run_id, decision, decided_at DESC);
