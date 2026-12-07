CREATE INDEX IF NOT EXISTS football_players_display_name_idx
  ON football_players (display_name);

CREATE INDEX IF NOT EXISTS football_lineups_match_source_player_idx
  ON football_lineups (match_id, source, player_id);
