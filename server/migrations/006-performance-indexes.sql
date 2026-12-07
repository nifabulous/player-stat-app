CREATE INDEX IF NOT EXISTS prediction_runs_recent_idx
  ON prediction_runs (sport, season, generated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS player_predictions_player_run_idx
  ON player_predictions (player_id, run_id, game_id);

CREATE INDEX IF NOT EXISTS games_season_date_idx
  ON games (sport, league, season, scheduled_at, id);
