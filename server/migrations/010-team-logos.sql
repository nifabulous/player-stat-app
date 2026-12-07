CREATE TABLE IF NOT EXISTS team_logos (
  team_id TEXT NOT NULL REFERENCES canonical_teams(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  logo_url TEXT NOT NULL,
  source_url TEXT,
  captured_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (team_id, provider),
  CHECK (length(trim(logo_url)) > 0)
);

CREATE INDEX IF NOT EXISTS team_logos_provider_idx ON team_logos (provider, captured_at DESC);
