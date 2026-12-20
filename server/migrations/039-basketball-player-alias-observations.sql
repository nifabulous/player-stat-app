CREATE TABLE IF NOT EXISTS basketball_player_alias_observations (
  provider TEXT NOT NULL,
  provider_player_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id) ON DELETE CASCADE,
  knowledge_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_player_id, season)
);

CREATE INDEX IF NOT EXISTS basketball_player_alias_observations_player_idx
  ON basketball_player_alias_observations (canonical_player_id, knowledge_at);
