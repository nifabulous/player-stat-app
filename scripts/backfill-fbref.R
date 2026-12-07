#!/usr/bin/env Rscript

# Backfill full player-match FBref tables through worldfootballR.
#
# Usage:
#   Rscript scripts/backfill-fbref.R ENG 1st 2024 data/fbref-backfill
#
# The job is deliberately one league/season at a time. FBref requests are
# paused between pages (FBREF_TIME_PAUSE, default 3 seconds) and completed
# stat-type files are reused on reruns.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 4) {
  stop("usage: Rscript scripts/backfill-fbref.R COUNTRY TIER SEASON_END_YEAR OUTPUT_DIR")
}

country <- toupper(trimws(args[[1]]))
tier <- trimws(args[[2]])
season_end_year <- as.integer(args[[3]])
output_dir <- args[[4]]
time_pause <- as.numeric(Sys.getenv("FBREF_TIME_PAUSE", "3"))
if (!is.finite(time_pause) || time_pause < 0) stop("FBREF_TIME_PAUSE must be a non-negative number")
if (!is.finite(season_end_year)) stop("SEASON_END_YEAR must be an integer")

if (!requireNamespace("worldfootballR", quietly = TRUE)) {
  stop("worldfootballR is not installed; run install.packages('worldfootballR') first")
}
if (!requireNamespace("readr", quietly = TRUE)) {
  stop("readr is not installed; run install.packages('readr') first")
}

dir.create(output_dir, recursive = TRUE, showWarnings = FALSE)
stat_types <- c("summary", "passing", "defense", "misc", "keeper")
file_for <- function(stat_type) {
  file.path(output_dir, sprintf("%s_M_%s_%s_player_advanced_match_stats.csv", country, tier, stat_type))
}

message(sprintf("Finding %s %s match URLs for season end year %d...", country, tier, season_end_year))
match_urls <- worldfootballR::fb_match_urls(
  country = country,
  gender = "M",
  season_end_year = season_end_year,
  tier = tier
)
if (length(match_urls) == 0) stop("worldfootballR returned no match URLs")
message(sprintf("Found %d matches. Output directory: %s", length(match_urls), normalizePath(output_dir, mustWork = FALSE)))

for (stat_type in stat_types) {
  output_file <- file_for(stat_type)
  if (file.exists(output_file) && file.info(output_file)$size > 0) {
    message(sprintf("Reusing existing %s", output_file))
    next
  }
  message(sprintf("Downloading %s player tables (pause %.1fs)...", stat_type, time_pause))
  rows <- tryCatch(
    worldfootballR::fb_advanced_match_stats(
      match_url = match_urls,
      stat_type = stat_type,
      team_or_player = "player",
      time_pause = time_pause
    ),
    error = function(error) stop(sprintf("%s download failed: %s", stat_type, conditionMessage(error)))
  )
  if (is.null(rows) || nrow(rows) == 0) stop(sprintf("%s returned no rows", stat_type))
  readr::write_csv(rows, output_file, na = "")
  message(sprintf("Wrote %d rows to %s", nrow(rows), output_file))
}

message("FBref backfill files are ready for the Node importer.")
