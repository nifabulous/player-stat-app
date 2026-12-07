ALTER TABLE market_lines ADD COLUMN scope TEXT NOT NULL DEFAULT 'game';

UPDATE market_lines
SET scope = CASE
  WHEN player_id IS NOT NULL THEN 'player'
  WHEN team_id IS NOT NULL THEN 'team'
  ELSE 'game'
END;

CREATE INDEX IF NOT EXISTS market_lines_scope_lookup_idx
  ON market_lines (game_id, scope, player_id, team_id, market, captured_at);
