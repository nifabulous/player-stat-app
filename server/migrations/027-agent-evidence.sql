CREATE TABLE IF NOT EXISTS agent_evidence (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  game_id TEXT REFERENCES games(id),
  player_id TEXT REFERENCES canonical_players(id),
  source_type TEXT NOT NULL CHECK (length(trim(source_type)) > 0),
  source_url TEXT,
  source_record_id TEXT,
  published_at TEXT,
  observed_at TEXT NOT NULL,
  expires_at TEXT,
  content_hash TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (agent_run_id, game_id, player_id, content_hash)
);

CREATE INDEX IF NOT EXISTS agent_evidence_run_idx
  ON agent_evidence (agent_run_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS agent_evidence_entity_idx
  ON agent_evidence (game_id, player_id, observed_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS agent_evidence_dedup_idx
  ON agent_evidence (agent_run_id, COALESCE(game_id, ''), COALESCE(player_id, ''), content_hash);

CREATE TABLE IF NOT EXISTS agent_findings (
  id TEXT PRIMARY KEY,
  agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
  game_id TEXT REFERENCES games(id),
  player_id TEXT REFERENCES canonical_players(id),
  finding_type TEXT NOT NULL CHECK (length(trim(finding_type)) > 0),
  severity TEXT NOT NULL CHECK (severity IN ('informational', 'low', 'medium', 'high', 'critical')),
  summary TEXT NOT NULL CHECK (length(trim(summary)) > 0),
  evidence_ids_json TEXT NOT NULL,
  recommendation TEXT,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (agent_run_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS agent_findings_run_idx
  ON agent_findings (agent_run_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS agent_findings_entity_idx
  ON agent_findings (game_id, player_id, status, created_at DESC);
