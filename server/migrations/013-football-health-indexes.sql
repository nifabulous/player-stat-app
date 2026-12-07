CREATE INDEX IF NOT EXISTS football_player_lines_position_idx
  ON football_player_lines (position, player_id);

CREATE INDEX IF NOT EXISTS football_matches_status_idx
  ON football_matches (status);
