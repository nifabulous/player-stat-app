#!/usr/bin/env bash
set -euo pipefail

# Convert the frozen FBref parquet release from pannadata into the CSV layout
# consumed by server/import-fbref.js. This keeps the raw parquet files intact
# and makes each country/season independently resumable.
#
# Usage:
#   scripts/export-pannadata-fbref.sh data/fbref-pannadata data/fbref-pannadata/exported

SOURCE_DIR="${1:-data/fbref-pannadata}"
OUTPUT_ROOT="${2:-data/fbref-pannadata/exported}"
SOURCE_DIR="$(cd "$SOURCE_DIR" && pwd)"
OUTPUT_ROOT="$(mkdir -p "$OUTPUT_ROOT" && cd "$OUTPUT_ROOT" && pwd)"

# Paths are pasted into DuckDB SQL string literals. Double any single quote so a path like
# "O'Brien/data" stays a literal instead of ending the string.
sql_literal() {
  printf '%s' "$1" | sed "s/'/''/g"
}
SOURCE_SQL="$(sql_literal "$SOURCE_DIR")"

for league in ENG ESP GER ITA FRA UCL UEL; do
  case "$league" in
    ENG) competition="Premier League" ;;
    ESP) competition="La Liga" ;;
    GER) competition="Bundesliga" ;;
    ITA) competition="Serie A" ;;
    FRA) competition="Ligue 1" ;;
    UCL) competition="UEFA Champions League" ;;
    UEL) competition="UEFA Europa League" ;;
  esac
  if [ "$league" = "UCL" ] || [ "$league" = "UEL" ]; then
    season_end_years="2018 2019 2020 2021 2022 2023 2024 2025 2026"
  else
    season_end_years="2021 2022 2023 2024 2025 2026"
  fi
  for season_end_year in $season_end_years; do
    season="$((season_end_year - 1))-$season_end_year"
    output_dir="$OUTPUT_ROOT/${league}_${season_end_year}"
    mkdir -p "$output_dir"
    metadata_file="$output_dir/metadata.csv"
    if [ ! -s "$metadata_file" ]; then
      partial_file="${metadata_file}.partial"
      rm -f "$partial_file"
      partial_sql="$(sql_literal "$partial_file")"
      duckdb <<SQL
COPY (
  SELECT
    m.fbref_id,
    m.match_url,
    m.match_date,
    m.home_team,
    m.away_team,
    m.home_score,
    m.away_score,
    m.home_team_id,
    m.away_team_id,
    m.kickoff_time,
    m.league,
    m.season
  FROM '${SOURCE_SQL}/metadata.parquet' m
  WHERE m.league = '${league}' AND m.season = '${season}'
) TO '${partial_sql}' (HEADER, DELIMITER ',');
SQL
      mv "$partial_file" "$metadata_file"
      echo "Exported ${league} ${season} metadata"
    fi
    for stat_type in summary passing defense misc keeper; do
      output_file="$output_dir/${league}_M_1st_${stat_type}_player_advanced_match_stats.csv"
      if [ -s "$output_file" ]; then
        continue
      fi
      # Write beside the final path and rename only after DuckDB succeeds, so an interrupted
      # export never leaves a partial CSV that the resume check would treat as complete.
      partial_file="${output_file}.partial"
      rm -f "$partial_file"
      partial_sql="$(sql_literal "$partial_file")"
      case "$stat_type" in
        summary)
          select_sql="
            s.player AS Player, s.pos AS Pos, s.age AS Age, s.min AS Min,
            s.gls AS Gls, s.ast AS Ast, s.sh AS Sh, s.so_t AS SoT, s.og AS Og,
            s.crd_y AS CrdY, s.crd_r AS CrdR, s.x_g AS xG_Expected, s.x_ag AS xAG_Expected"
          ;;
        passing)
          select_sql="
            s.player AS Player, s.pos AS Pos, s.age AS Age, s.min AS Min,
            s.cmp AS Cmp_Total, s.att AS Att_Total, s.x_ag AS xAG,
            s.x_a AS xA, s.kp AS KP"
          ;;
        defense)
          select_sql="
            s.player AS Player, s.pos AS Pos, s.age AS Age, s.min AS Min,
            s.tkl AS Tkl_Tackles, s.int AS Int"
          ;;
        misc)
          select_sql="
            s.player AS Player, s.pos AS Pos, s.age AS Age, s.min AS Min,
            s.crd_y AS CrdY, s.crd_r AS CrdR, s.fls AS Fls, s.off AS Off,
            s.won AS Won_Aerial_Duels, s.lost AS Lost_Aerial_Duels"
          ;;
        keeper)
          select_sql="
            s.player AS Player, s.age AS Age, s.min AS Min,
            s.so_ta AS SoTA_Shot_Stopping, s.saves AS Saves_Shot_Stopping"
          ;;
      esac
      duckdb <<SQL
COPY (
  SELECT
    ${select_sql},
    s.match_url AS MatchURL,
    s.league AS League,
    '${competition}' AS Competition_Name,
    m.match_date AS Match_Date,
    m.match_date AS Date,
    NULL::VARCHAR AS Matchweek,
    m.home_team AS Home_Team,
    m.away_team AS Away_Team,
    s.team AS Team,
    CASE WHEN s.is_home THEN 'Home' ELSE 'Away' END AS Home_Away,
    s.season AS Season,
    ${season_end_year} AS Season_End_Year
  FROM '${SOURCE_SQL}/${stat_type}.parquet' s
  JOIN '${SOURCE_SQL}/metadata.parquet' m USING (match_url)
  WHERE s.league = '${league}' AND s.season = '${season}'
) TO '${partial_sql}' (HEADER, DELIMITER ',');
SQL
      mv "$partial_file" "$output_file"
      echo "Exported ${league} ${season} ${stat_type}"
    done
  done
done
