# Full-review remediation operations

This is the runbook for the security, data-integrity, prediction, and performance safeguards added in the full review.

## Safe configuration

Copy the template and keep the resulting file private:

```sh
cp .env.example .env
chmod 600 .env
# macOS permission check; the command prints 600 when the file is private.
stat -f '%Lp' .env
```

`.env` is ignored by git. API keys are sent only in provider headers, never in URLs, cached payload keys, logs, or API
responses. Outbound requests reject redirects and use `PSL_FETCH_TIMEOUT_MS` (20 seconds by default). Malformed or
non-local request targets receive JSON errors without terminating the server.

## Import and backup safety

The canonical NBA importer is safe to repeat and has a dry-run mode:

```sh
npm run import-nba-daily -- --source auto --season 2026 --dry-run
npm run import-nba-daily -- --source auto --season 2026
```

Promotion is the commit boundary. A failure before promotion can fail/fallback; a failure after promotion is recorded
as a warning and never starts a second provider import over committed data. Dry runs close their import run and perform
no canonical writes.

Schema migrations create SQLite-consistent snapshots with `VACUUM INTO` under `data/backups/`. The server removes
that snapshot once the migrations commit, and keeps it when a migration fails. The positions importer backs up only
when it will mutate the database. Retention is a safe report by default:

```sh
npm run storage:retention:dry-run
node scripts/storage-retention.js --apply --keep 7 --target data/backups/<exact-old-backup>.db
```

An applied retention operation moves explicitly named old backups to `data/retention-archive/`; it does not delete
anything unless `--purge` is explicitly supplied. Keep the archive until the backup has been verified.

Generated exports, models, and smoke output can be reviewed before removal; do not use a broad recursive delete against
the repository. The safe cleanup targets are explicit files or directories under these ignored paths:

```sh
find data/exports data/models output -type f -maxdepth 2 -print
node scripts/storage-retention.js --dry-run
```

## Identity review

Daily imports automatically reconcile only exact normalized name/team matches and reviewed aliases. Ambiguous near-name
matches remain unresolved and are visible here:

```sh
curl 'http://localhost:3000/api/identity-review?provider=espn-schedule&season=2026%2F27&resolution=unresolved&limit=500'
```

Review provider id, team, appearances, and evidence before adding an override. The merge path checks foreign-key
conflicts and commits the merge transactionally.

## Predictions and pagination

The active transparent baseline is `rolling-form`. Its current version and immutable fingerprint are `MODEL_VERSION` and
`MODEL_CONFIG_FINGERPRINT` in `server/prediction-core.js`. Prediction rows retain model name/version,
cutoff, and generation timestamps. Season evaluation deduplicates only for scoring by
`(modelName, modelVersion, playerId, gameId)`; raw runs remain in the audit tables.

The predictions endpoint is bounded to 100 rows by default. The UI loads its first page, then requests the next page
only when the user selects **Load more forecasts** (or advances past the loaded page). Direct clients should use
`limit=100&offset=0,100,200,...`; offsets above 10,000 are rejected.

Settled DNP rows are counted separately and excluded from played-stat MAE. A played zero remains a played zero. Recent
minutes and production use played game lines only; unknown starter evidence is not treated as a bench start. Injury
snapshots write explicit availability clearings when a previously active report disappears.

## Challenger training

The Python challenger is intentionally standard-library-only until the documented sample gate is reached. It uses the
plain rolling-form baseline in every chronological walk-forward fold and reports fold sizes, leakage checks, and
game-level bootstrap confidence intervals for MAE deltas:

```sh
npm run export-prediction-training -- --sport basketball --season 2026/27 --format jsonl
npm run validate-ml-data -- --input data/exports/prediction-training-2026-27.jsonl --strict
npm run train-challenger -- --input data/exports/prediction-training-2026-27.jsonl \
  --output data/models/challenger-2026-27.json \
  --model-output data/models/challenger-2026-27-artifact.json \
  --minimum-train-groups 3 --walk-forward-folds 3 --bootstrap-samples 1000
```

The challenger is retained unless it improves the configured metrics and calibration guardrails in the walk-forward
report. It never silently replaces the production baseline.

## Football replay and enrichment status

Football replay is separate from the basketball prediction ledger. It reads the canonical `football_*` tables and writes
an immutable JSONL research export; it never inserts forecasts or changes the live read model:

```sh
npm run replay-football -- --competition "Premier League" --from-season 2020 \
  --output data/exports/football-prediction-replay-premier-league-2020-26.jsonl
npm run validate-football-replay -- \
  --input data/exports/football-prediction-replay-premier-league-2020-26.jsonl
npm run train-football-challenger -- \
  --input data/exports/football-prediction-replay-premier-league-2020-26.jsonl \
  --output data/models/football-challenger-premier-league.json \
  --model-output data/models/football-challenger-premier-league-artifact.json
```

The replay uses only rows before each match cutoff for rolling player, opponent, team, rest, home/away, and prior-lineup
features. Prior lineup appearances, starts, unused-substitute rate, last role, and lineup rest are retained even when
the selected lines and lineup providers use different canonical player ids; a normalized source-team/player-name bridge
is used only for that availability state. Use `--from`/`--to` to select an output window while retaining earlier matches as warm-up history. Non-empty
exports require `--replace` before regeneration. The current local validation export contains 70,093 Premier League
appearance rows across 2,615 finished matches; it is a schema-v1 training artifact, not a production model.
The replay validator reports 70,093 rows, zero duplicate player-games, zero cutoff violations, and complete core
minutes/goals/assists coverage. Shots-on-target are currently unavailable in this Transfermarkt-only line source and
ratings are sparse, so those optional targets remain missing rather than being converted to zero.
The current research challenger uses chronological folds and is deliberately not eligible for production promotion:
goals and assists improve against the rolling baseline (MAE 0.400 to 0.137 and 0.303 to 0.106), while minutes worsen
(17.750 to 20.969). Do not use the report as a betting model. Forward FPL availability is exposed through
`GET /api/football/availability`, and confirmed provider team sheets are exposed through
`GET /api/football/lineups?matchId=...&cutoff=...`. Flashscore captures those sheets only in the near-kickoff refresh
window and stores the observation time so downstream football predictions can apply them point-in-time safely.

The availability response is point-in-time safe: it selects the latest FPL snapshot at or before the requested cutoff,
maps FPL statuses to normalized availability probabilities, and reports freshness rather than silently treating stale
data as current. Historical starter likelihood is explicitly labeled as a prior, not a confirmed future starter.

The current local football enrichment state is:

- Transfermarkt: 67 competition/season groups imported successfully, with 17,867 source matches, 463,159 player lines,
  and 730,722 lineup rows.
- FPL: 674 2026/27 status snapshots, 150 linked to canonical players.
- Identity bridge: 6,452 report-only candidates; no merges were applied automatically.
- `GET /api/data-health` reports canonical football coverage directly from the `football_*` tables. A stale legacy
  API-Football warning may remain until that old snapshot is refreshed; it does not mean the canonical football tables
  are empty.

## Verification checklist

```sh
npm test
npm run architecture:check
npm run performance:smoke
python3 -m py_compile ml/train_challenger.py ml/validate_training_data.py ml/validate_football_replay.py ml/train_football_challenger.py
```

`npm run performance:smoke` expects the local server on `http://localhost:3000`; it checks status, dataset, bounded
predictions, and bounded slate payloads. Provider-dependent live coverage, current roster availability, and source
licence restrictions remain external conditions and must be reported rather than filled with guessed data.
