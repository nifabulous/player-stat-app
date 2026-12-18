-- Migration draft for F05/F07: team goal kicks and throw-ins per match.
-- Staged for coordinated numbering by ChatGPT (platform owner). Football code writes these columns only when they
-- exist, so the code can merge before this draft is numbered; capture starts once it is applied.
--
-- NULL means the provider did not report the stat (Flashscore only carries goal kicks from the 2026/27 season and
-- omits the label for some matches). It is never zero. Source: Flashscore team statistics feed, stat ids 20 and 18.

ALTER TABLE football_match_team_stats ADD COLUMN goal_kicks INTEGER CHECK (goal_kicks IS NULL OR goal_kicks >= 0);
ALTER TABLE football_match_team_stats ADD COLUMN throw_ins INTEGER CHECK (throw_ins IS NULL OR throw_ins >= 0);

-- When the goal kick value was first stored or last changed. Backfilled history was not known to the system at the
-- time of the match, so a forecast made at an earlier cutoff must not use it. NULL means the capture time is unknown.
ALTER TABLE football_match_team_stats ADD COLUMN goal_kicks_captured_at TEXT;
