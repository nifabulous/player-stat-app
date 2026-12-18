ALTER TABLE agent_runs ADD COLUMN competition TEXT NOT NULL DEFAULT 'global';

CREATE INDEX IF NOT EXISTS agent_runs_competition_idx
  ON agent_runs (agent_name, sport, competition, season, started_at DESC);
