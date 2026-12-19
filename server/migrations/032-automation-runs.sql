CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  job_key TEXT NOT NULL,
  sport TEXT NOT NULL,
  competition TEXT NOT NULL DEFAULT 'global',
  season TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  attempt_token TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  result_json TEXT,
  error_message TEXT,
  UNIQUE (job_key, sport, competition, season, scheduled_for)
);

CREATE INDEX IF NOT EXISTS automation_runs_lookup_idx
  ON automation_runs (job_key, sport, competition, season, started_at DESC);
