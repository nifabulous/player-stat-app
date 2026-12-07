CREATE INDEX IF NOT EXISTS player_game_lines_player_idx
  ON player_game_lines (player_id, game_id);

CREATE INDEX IF NOT EXISTS games_team_schedule_idx
  ON games (home_team_id, season, scheduled_at);

CREATE INDEX IF NOT EXISTS games_away_schedule_idx
  ON games (away_team_id, season, scheduled_at);
