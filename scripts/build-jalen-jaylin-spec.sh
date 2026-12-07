#!/usr/bin/env bash
set -euo pipefail
# Builds the Jalen/Jaylin Williams repair spec. Restored rows come from the last clean backup
# (25 Nov 08:29), read with an immutable URI so the backup file is never modified. That backup predates
# migration 004, so played/availability_status take the defaults migration 004 gave existing rows (played, 1).
BACKUP="file:data/backups/app.db-2026-11-25T08-29-24-744Z.db?immutable=1"
JAYLIN_OLD="10eb4ec5-38a6-4d0d-9467-ce9a973f912e"
GAMES="'bb5220d2-cb71-4f92-91d6-408e1c4dc310','30da4c37-16e1-40c6-807d-281eec526f43','23dea0bd-87a9-41ed-8dec-3a2c3f80e6ea'"
FORECASTS="'98ce2cc2-7752-4e63-a422-ea1b413ae6d6','871e5bfe-c403-46fe-a24d-71e064e334cb','11556518-873c-4330-81fe-73e725886af4','58d3ebf0-8392-4066-9668-6c68cea3a9ae'"
mkdir -p data/repairs
LINES="$(sqlite3 -json "$BACKUP" "SELECT game_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, 1 AS played, 'played' AS availability_status, NULL AS not_played_reason FROM player_game_lines WHERE player_id = '$JAYLIN_OLD' AND game_id IN ($GAMES) ORDER BY game_id;")"
FORECAST_ROWS="$(sqlite3 -json "$BACKUP" "SELECT id, run_id, game_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at FROM player_predictions WHERE player_id = '$JAYLIN_OLD' AND id IN ($FORECASTS) ORDER BY id;")"
python3 -I - "$LINES" "$FORECAST_ROWS" > data/repairs/2026-11-27-split-jalen-jaylin-williams.json <<'PY'
import json, sys
lines, forecasts = json.loads(sys.argv[1]), json.loads(sys.argv[2])
assert len(lines) == 3, f'expected 3 restored lines, got {len(lines)}'
assert len(forecasts) == 4, f'expected 4 restored forecasts, got {len(forecasts)}'
print(json.dumps({
  "id": "2026-11-27-split-jalen-jaylin-williams",
  "season": "2026/27",
  "keepPlayerId": "230f0006-677d-4d58-926b-549d1adabe53",
  "splitPlayerId": "36e655a4-ab22-52e8-872c-4d4d3142a0b8",
  "aliases": [{"provider": "espn-schedule", "providerPlayerId": "4593803"},
              {"provider": "flashscore-web", "providerPlayerId": "flashscore-player-4G5tbqUi"}],
  "linesToSplit": [{"gameId": "bb5220d2-cb71-4f92-91d6-408e1c4dc310", "minutes": 30, "points": 12},
                   {"gameId": "30da4c37-16e1-40c6-807d-281eec526f43", "minutes": 33, "points": 21},
                   {"gameId": "23dea0bd-87a9-41ed-8dec-3a2c3f80e6ea", "minutes": 32, "points": 8}],
  "linesToRestore": lines,
  "injuryProviderPlayerId": "4593803",
  "evidenceAthleteId": "4593803",
  "forecastsToSplit": ["9bca7cc0-5b5a-4a9d-9d68-10dc82f7ab50", "487d28e7-dd40-486c-9985-e883a4925459",
                       "2e516154-e1d1-4095-9479-3905dc2de866", "765f2f10-0a56-405d-a2c9-0219782ab953"],
  "forecastsToRestore": forecasts,
  "forecastsToExclude": {"ids": ["80d02990-0cc0-482b-b944-7bd59c00e6fb", "63793920-b461-444f-b3eb-f72a6b9acdb6",
                                 "a3671191-06eb-4ad0-b8bb-7741578da07e", "b3cf3cb4-d133-4439-a0ef-077962f94fe1",
                                 "8c2ffcc5-3fb1-4309-8f4c-e0175d1e06f7", "63d74c80-632f-4c60-b24e-a5384865fad0"],
                         "reason": "identity fusion 2026-11-26: inputs mixed Jalen and Jaylin Williams (minutes and injury)"}
}, indent=2))
PY
echo "wrote data/repairs/2026-11-27-split-jalen-jaylin-williams.json"
