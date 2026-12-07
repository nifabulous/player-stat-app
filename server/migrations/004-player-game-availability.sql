ALTER TABLE player_game_lines ADD COLUMN played INTEGER NOT NULL DEFAULT 1 CHECK (played IN (0, 1));
ALTER TABLE player_game_lines ADD COLUMN availability_status TEXT NOT NULL DEFAULT 'played' CHECK (availability_status IN ('played', 'did-not-play', 'unknown'));
ALTER TABLE player_game_lines ADD COLUMN not_played_reason TEXT;

CREATE INDEX IF NOT EXISTS player_game_lines_status_idx
  ON player_game_lines (game_id, played, availability_status);
