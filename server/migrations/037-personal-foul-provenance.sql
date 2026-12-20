-- Keep retrospective personal-foul imports distinct from values known when the
-- original player-game line was written.  Existing observation rows seed the
-- provenance columns; future backfills update them atomically with counts_json.
ALTER TABLE player_game_lines ADD COLUMN personal_fouls_observed_at TEXT;
ALTER TABLE player_game_lines ADD COLUMN personal_fouls_imported_at TEXT;
ALTER TABLE player_game_lines ADD COLUMN personal_fouls_source TEXT;

UPDATE player_game_lines
SET personal_fouls_observed_at = (
      SELECT o.observed_at FROM personal_foul_observations o
      WHERE o.game_id = player_game_lines.game_id AND o.player_id = player_game_lines.player_id
      ORDER BY o.imported_at DESC, o.observed_at DESC, o.id DESC LIMIT 1
    ),
    personal_fouls_imported_at = (
      SELECT o.imported_at FROM personal_foul_observations o
      WHERE o.game_id = player_game_lines.game_id AND o.player_id = player_game_lines.player_id
      ORDER BY o.imported_at DESC, o.observed_at DESC, o.id DESC LIMIT 1
    ),
    personal_fouls_source = (
      SELECT o.provider FROM personal_foul_observations o
      WHERE o.game_id = player_game_lines.game_id AND o.player_id = player_game_lines.player_id
      ORDER BY o.imported_at DESC, o.observed_at DESC, o.id DESC LIMIT 1
    )
WHERE EXISTS (
  SELECT 1 FROM personal_foul_observations o
  WHERE o.game_id = player_game_lines.game_id AND o.player_id = player_game_lines.player_id
);

CREATE INDEX IF NOT EXISTS player_game_lines_pf_provenance_idx
  ON player_game_lines (personal_fouls_imported_at, personal_fouls_observed_at);
