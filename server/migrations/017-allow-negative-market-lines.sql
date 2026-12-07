DROP INDEX IF EXISTS market_lines_lookup_idx;
DROP INDEX IF EXISTS market_lines_scope_lookup_idx;

ALTER TABLE market_lines RENAME TO market_lines_legacy;

CREATE TABLE market_lines (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT REFERENCES canonical_players(id),
  team_id TEXT REFERENCES canonical_teams(id),
  scope TEXT NOT NULL DEFAULT 'game',
  market TEXT NOT NULL,
  selection TEXT,
  line REAL,
  odds REAL,
  over_odds REAL,
  under_odds REAL,
  source_url TEXT,
  payload_json TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  CHECK (player_id IS NOT NULL OR team_id IS NOT NULL OR selection IS NOT NULL),
  CHECK (odds IS NULL OR odds > 1),
  CHECK (over_odds IS NULL OR over_odds > 1),
  CHECK (under_odds IS NULL OR under_odds > 1),
  UNIQUE (provider, captured_at, game_id, player_id, team_id, market, selection, line)
);

INSERT INTO market_lines (id, provider, captured_at, game_id, player_id, team_id, scope, market, selection, line,
    odds, over_odds, under_odds, source_url, payload_json, imported_at)
  SELECT id, provider, captured_at, game_id, player_id, team_id, scope, market, selection, line,
    odds, over_odds, under_odds, source_url, payload_json, imported_at
  FROM market_lines_legacy;

DROP TABLE market_lines_legacy;

CREATE INDEX market_lines_lookup_idx
  ON market_lines (game_id, player_id, team_id, market, captured_at);

CREATE INDEX market_lines_scope_lookup_idx
  ON market_lines (game_id, scope, player_id, team_id, market, captured_at);
