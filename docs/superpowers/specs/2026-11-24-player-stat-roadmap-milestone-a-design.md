# Player Stat Lab Roadmap and Milestone A Design

**Date:** 24 November 2026  
**Status:** Approved roadmap and Milestone A design  
**Primary product use:** Betting research, with secondary scouting, fantasy, and fan use cases

**Implementation checkpoint (25 November 2026):** NBA canonical imports, ESPN fallback results, injury snapshots,
reviewed identity reconciliation, and the first Python challenger are live. The new ESPN roster enrichment path has
resolved official positions for 528 players in 2026/27; only Tristan Enaruna, Dalen Terry, and Lawson Lovering remain
without a current ESPN roster position and are intentionally left unresolved.
The isolated football history store now also contains the five Big Five leagues for seasons 2022–2024 from the
FBref/pannadata release, with full regular-season match coverage (15 new snapshots; older 2021 snapshots remain
available).
Flashscore current-season football coverage now includes twenty domestic competitions plus UEFA Champions League and
UEFA Nations League, with finished player lines, scores, upcoming fixtures, explicit match status, and repeatable
provenance-isolated imports. The daily refresh is scheduled for 08:00 Africa/Lagos. The five-season Flashscore
historical backfill for the twenty domestic competitions is now complete for fixtures and scores; detailed player feeds
remain an explicit, targeted opt-in because historical lineup/statistics availability varies by competition. The
configured live API-Football snapshot remains unchanged.

## Product direction

Player Stat Lab will become a source-audited basketball research application that combines fixtures, match-level player
history, probabilistic player-stat forecasts, and model evaluation. It will remain useful as a general statistics
dashboard, but prediction accuracy and uncertainty will be designed for betting research rather than guaranteed picks or
automatic wagering.

The roadmap is ordered so every later capability is built on canonical, reproducible game data:

1. Milestone A: canonical data platform, positions, fixtures, daily imports, and historical normalization.
2. Milestone B: fixtures, Match Center, player game logs, form, opponent history, and data-health views.
3. Milestone C: player prediction foundation and time-safe backtesting.
4. Milestone D: controlled learning, model evaluation, and betting-research views.
5. Milestone E: team-level predictions after player models have a reliable evaluation history.

## Milestone A goals

- Replace provider IDs as the application's identity layer with canonical players, teams, and games.
- Store scheduled fixtures and completed matches in normalized tables.
- Store one normalized player-game line for each player appearance.
- Remove the basketball `SF` fallback and preserve real, season-specific position evidence.
- Import NBA 2026/27 incrementally every day at 08:00 Africa/Lagos.
- Select API-NBA automatically when a key is configured, use ESPN scoreboard/summary as the public completed-game fallback, and retain Flashscore as the final fallback provider.
- Preserve the difference between a player who played zero and a player who was listed but did not play.
- Capture ESPN injury reports daily and feed timestamped availability evidence into upcoming-game forecasts.
- Prevent partial, failed, or conflicting imports from corrupting the last good dataset.
- Normalize the existing hoopR and Flashscore game history for later model training.
- Preserve source provenance, raw observations, QA results, and import-run history.

## Non-goals for Milestone A

- No player or team predictions.
- No odds ingestion or betting-edge calculation.
- No automatic bet placement.
- No live-play-by-play interface.
- No redesign of the existing dashboard beyond replacing false positions with explicit unknown values.
- No destructive replacement of the existing aggregate or historical tables until the normalized read path is verified.

## Architecture

Milestone A adds a canonical game-data layer beside the current aggregate tables. Provider adapters produce a common
normalized batch. The batch is validated before a single transaction promotes it into canonical tables. Existing
dashboard aggregates remain a read model derived from the promoted records.

```text
API-NBA ───────┐
               ├─ provider adapter ─ normalized batch ─ validation ─ canonical tables
Flashscore ────┘                                               │
                                                               ├─ aggregate snapshot
hoopR history ─ historical adapter ─ canonical backfill ───────┤
                                                               └─ future prediction features
```

Provider payloads and observations are retained for auditability. Canonical records identify the game or person; they
do not erase which provider supplied a value.

## Pre-build feasibility gate

Before database implementation begins, verify both live-source paths with read-only probes and saved fixtures:

- API-NBA can list 2026/27 fixtures, final games, and player box scores for the configured subscription.
- Flashscore can be accessed unattended under the user's permitted workflow without relying on a manually open tab.
- The Flashscore path can retrieve the NBA fixture list, final score, complete player table, player profile or roster
  evidence, and stable provider IDs.
- The fallback path can respect conservative request pacing and complete a normal daily increment without exhausting the
  source or leaving browser state as hidden application data.
- Twenty representative player profiles, including multi-position players, rookies, traded players, abbreviated names,
  and players with missing profile fields, are checked before the position resolver is finalized.

The feasibility gate produces saved provider fixtures for tests. If unattended Flashscore access cannot meet these
requirements, the fallback remains manual until another permitted provider is configured; the scheduler must report that
state instead of pretending the daily import succeeded.

## Canonical identity

### Players

A player receives one application-owned `canonical_players.id`. Provider identifiers are stored in
`player_aliases(provider, provider_player_id, season, canonical_player_id)`. An alias is unique for its provider,
provider ID, and season.

Resolution order:

1. Existing provider alias.
2. Exact reviewed cross-provider mapping.
3. Normalized full name plus compatible team and season.
4. Manual alias override when the automatic match is ambiguous.
5. New canonical player when no safe match exists.

Initials, surname-only labels, or fuzzy name similarity alone must never merge two players. Low-confidence matches are
recorded as unresolved and surfaced in the import report.

### Teams

Teams use application-owned canonical IDs and `team_aliases`. Resolution uses the provider team ID first and an
explicit reviewed mapping second. Team-name similarity is advisory and cannot silently merge franchises.

### Games

A game receives one canonical ID and one or more provider aliases. Game resolution requires league, season, scheduled
date window, canonical home team, and canonical away team. Provider game IDs are stored in `game_sources`.

Rescheduled games retain their canonical ID when both teams and the provider alias match. A new provider record that
could match two existing games is rejected for manual reconciliation.

## Database design

The schema is additive. Existing `teams`, `players`, `player_splits`, and `historical_datasets` remain readable while
the new layer is validated.

### `schema_migrations`

- `version INTEGER PRIMARY KEY`
- `name TEXT NOT NULL`
- `applied_at TEXT NOT NULL`

Canonical IDs are application-owned UUID strings generated once with Node's `crypto.randomUUID()`. Provider aliases,
not names or import order, reconnect later observations to those IDs.

### `canonical_teams`

- `id TEXT PRIMARY KEY`
- `sport TEXT NOT NULL`
- `league TEXT NOT NULL`
- `name TEXT NOT NULL`
- `active INTEGER NOT NULL`
- unique `(sport, league, name)`

### `team_aliases`

- `provider TEXT NOT NULL`
- `provider_team_id TEXT NOT NULL`
- `season TEXT NOT NULL`
- `canonical_team_id TEXT NOT NULL`
- `source_url TEXT`
- unique `(provider, provider_team_id, season)`

### `canonical_players`

- `id TEXT PRIMARY KEY`
- `sport TEXT NOT NULL`
- `display_name TEXT NOT NULL`
- `birth_date TEXT`
- `created_at TEXT NOT NULL`

### `player_aliases`

- `provider TEXT NOT NULL`
- `provider_player_id TEXT NOT NULL`
- `season TEXT NOT NULL`
- `canonical_player_id TEXT NOT NULL`
- `provider_name TEXT NOT NULL`
- `canonical_team_id TEXT`
- `resolution TEXT NOT NULL` with values `provider-id`, `reviewed`, `name-team`, or `unresolved`
- `confidence REAL NOT NULL` between `0` and `1`
- unique `(provider, provider_player_id, season)`

### `games`

- `id TEXT PRIMARY KEY`
- `sport TEXT NOT NULL`
- `league TEXT NOT NULL`
- `season TEXT NOT NULL`
- `scheduled_at TEXT NOT NULL` in UTC
- `status TEXT NOT NULL` with values `scheduled`, `live`, `final`, `postponed`, or `cancelled`
- `home_team_id TEXT NOT NULL`
- `away_team_id TEXT NOT NULL`
- `home_score REAL`
- `away_score REAL`
- `selected_source TEXT NOT NULL`
- `updated_at TEXT NOT NULL`
- index `(sport, league, season, scheduled_at)`

### `game_sources`

- `game_id TEXT NOT NULL`
- `provider TEXT NOT NULL`
- `provider_game_id TEXT NOT NULL`
- `source_url TEXT`
- `status TEXT NOT NULL`
- `scheduled_at TEXT NOT NULL`
- `home_score REAL`
- `away_score REAL`
- `payload_json TEXT NOT NULL`
- `payload_hash TEXT NOT NULL`
- `fetched_at TEXT NOT NULL`
- unique `(provider, provider_game_id)`

### `player_game_lines`

- `game_id TEXT NOT NULL`
- `player_id TEXT NOT NULL`
- `team_id TEXT NOT NULL`
- `provider TEXT NOT NULL`
- `started INTEGER`
- `position TEXT`
- `minutes REAL`
- `points REAL`
- `counts_json TEXT NOT NULL`
- `rating REAL`
- `source_url TEXT`
- `updated_at TEXT NOT NULL`
- `played INTEGER NOT NULL` (`0` for did-not-play, `1` for a player who appeared)
- `availability_status TEXT NOT NULL` (`played`, `did-not-play`, or `unknown`)
- `not_played_reason TEXT`
- primary key `(game_id, player_id)`

The canonical line uses the selected game source for a given promoted batch. Alternative provider observations remain in
`game_sources` and the import report; a single line is never assembled from half API-NBA and half Flashscore fields.

### `player_positions`

- `player_id TEXT NOT NULL`
- `season TEXT NOT NULL`
- `primary_position TEXT`
- `secondary_position TEXT`
- `source TEXT NOT NULL`
- `confidence REAL NOT NULL` between `0` and `1`
- `source_url TEXT`
- `retrieved_at TEXT NOT NULL`
- primary key `(player_id, season)`

An unknown position is stored as `NULL`, rendered as `—`, and excluded from position-specific percentiles. It is never
converted to `SF`.

### `import_runs`

- `id TEXT PRIMARY KEY`
- `started_at TEXT NOT NULL`
- `finished_at TEXT`
- `season TEXT NOT NULL`
- `requested_source TEXT NOT NULL`
- `selected_source TEXT`
- `fallback_from_run_id TEXT`
- `status TEXT NOT NULL` with values `running`, `succeeded`, `failed`, or `fallback`
- `fixtures_seen INTEGER NOT NULL`
- `final_games_seen INTEGER NOT NULL`
- `canonical_games_changed INTEGER NOT NULL`
- `player_lines_changed INTEGER NOT NULL`
- `aliases_created INTEGER NOT NULL`
- `unresolved_identities INTEGER NOT NULL`
- `warning_count INTEGER NOT NULL`
- `summary_json TEXT NOT NULL`

Secrets and raw authorization headers are never stored in this table, provider payloads, or logs.

### Outcome and injury semantics

Completed prediction actuals include `minutes`, `points`, `rebounds`, `assists`, `threes`, and `pra`, plus `played`,
`status`, and `reason`. A DNP is settled as a completed outcome with zero stat values and an explicit reason; a player
who appeared and recorded zeros remains `played`. Older actual JSON rows are backfilled when the daily importer runs.
DNP rows are tracked separately and excluded from player-performance MAE and the future training export, because they do
not measure on-court production.

ESPN's daily injuries endpoint is stored in `player_injury_reports` as an auditable snapshot. For teams with upcoming
fixtures, the same rows are copied into `player_availability_evidence`, so the baseline forecast can lower or zero
minutes before tip-off. Injury retrieval is best-effort: a failed injury request is reported as a warning without
discarding a successful game-results import.

## Provider selection and fallback

`PSL_BASKETBALL_SOURCE=auto` is the default for the daily command.

1. If `PSL_API_NBA_KEY` is configured, the command performs a small authenticated capability check.
2. A successful check selects API-NBA.
3. A missing key selects Flashscore; an API-NBA failure in `auto` first tries the public ESPN scoreboard and summary
   endpoints for recent finals and upcoming fixtures, then tries Flashscore if ESPN cannot provide a complete batch.
4. An invalid key, exhausted quota, transport failure, malformed response, or failed API-NBA validation aborts the
   staged API-NBA batch.
5. The command starts a new fallback run from the last committed cursor; ESPN completed games include player box scores
   and are eligible to settle predictions, while Flashscore still requires a fresh sanitized capture.
6. The fallback is recorded in `import_runs`; no uncommitted API-NBA data is retained in canonical tables.

When a later successful API-NBA run disagrees with a previous Flashscore fallback observation, both observations remain
auditable. API-NBA becomes the selected canonical source only after the API batch passes validation. Changed final scores
or player totals are reported as corrections.

## Daily import command

The deterministic project command is the source of truth:

```sh
npm run import-nba-daily
```

Supported operational flags:

- `--dry-run`: fetch, normalize, and validate without promoting records.
- `--source auto|api-nba|espn-schedule|flashscore-web`: override source selection for a manual run.
- `--season 2026`: select the NBA 2026/27 season.
- `--date YYYY-MM-DD`: reconcile one NBA game date.
- `--positions-only`: retry unresolved player positions without refetching all game lines.

The normal run imports scheduled fixtures and new or changed final games. The ESPN fallback looks back three calendar
days by default and fetches completed-game summaries so scores and player lines can settle predictions. It does not
refetch unchanged final games when the stored payload hash and provider status are unchanged.

## Position resolution

Position evidence is resolved in this order:

1. A configured official league or roster source.
2. A Flashscore player profile or team roster.
3. `data/player-position-overrides.json`, with source URL, retrieval date, and reviewer note.
4. Explicit unknown.

Google search may help a person find an authoritative page, but search snippets are not an automated source and are not
stored as evidence.

Position values support `PG`, `SG`, `SF`, `PF`, and `C`, with an optional secondary position. Raw provider labels such as
`G-F` or `Forward-Center` are retained in source evidence and mapped deterministically.

Position-evidence confidence is deterministic: official roster `1.0`, reviewed sourced override `0.95`, Flashscore
profile or team roster `0.90`, and unresolved `0.0`. These values describe source confidence, not prediction confidence.

Position enrichment must not become a prerequisite for publishing otherwise valid game data. A failed or unavailable
position lookup publishes the game with an unresolved-position warning and retries enrichment on a later run.

## Historical normalization

Milestone A normalizes existing NBA history without deleting the historical snapshots:

- hoopR seasons 2019/20 through 2025/26.
- Flashscore NBA 2026/27 through the latest successful daily run.

The backfill uses provider game and player IDs where present. Cross-provider player merges require the canonical identity
rules above. Ambiguous aliases remain separate until reviewed; model training must exclude unresolved duplicate identities.

The historical `SF` placeholders are discarded during normalization. Positions are backfilled only when reliable evidence
exists; otherwise they remain unknown.

## Validation and publication

Network fetches occur before the promotion transaction. The normalized batch is held outside canonical tables, validated,
then promoted in one SQLite transaction.

Hard failures block publication:

- duplicate provider or canonical game aliases
- duplicate `(game, player)` lines
- a line referencing a player or team that cannot be resolved safely
- a final game without both teams or a final score
- a player line referencing a team outside its game
- non-finite or negative count statistics
- final team player-points totals that do not reconcile to the team score
- malformed or incomplete provider payloads

Warnings are published but surfaced:

- provider PTS disagrees with displayed shooting components
- unresolved position
- missing birth date
- changed final score or corrected player line
- a scheduled game is stale, postponed, or moved

Provider PTS remains authoritative for points-based metrics when present. Shooting components remain independently stored
for field-goal percentages and validation warnings.

## Automation skill and schedule

The reusable Codex skill is named `nba-26-27-daily-import`. It wraps the deterministic project command; it does not
contain separate scraping or database logic.

The skill must:

- confirm it is operating in the Player Stat Lab project
- run the daily command and capture its structured summary
- report the selected provider, fallback state, imported counts, unresolved identities, and QA warnings
- stop after one failed primary attempt and one failed fallback attempt
- never expose API keys or raw authorization headers
- avoid destructive database recovery; failed runs preserve the last good dataset

A recurring automation invokes the skill at **08:00 Africa/Lagos every day**. Manual catch-up runs use the same command and
validation path.

## Testing strategy

### Unit tests

- canonical player, team, and game identity resolution
- ambiguous-name refusal and reviewed alias overrides
- position mapping and explicit unknown behavior
- API-NBA and Flashscore adapters using saved provider fixtures
- source selection, health check, and fallback decisions
- batch validation and provider PTS warnings

### Database tests

- additive migration from the current `app.db`
- uniqueness and foreign-key constraints
- transaction rollback on validation or aggregate-rebuild failure
- idempotent re-import of the same provider payload
- provider correction history and selected-source changes

### Integration tests

- successful API-NBA daily run
- missing-key Flashscore run
- failed API-NBA run followed by a clean Flashscore fallback
- failed primary and failed fallback preserving the previous database state
- normalized hoopR and Flashscore backfills
- aggregate totals matching canonical player-game lines

### Operational verification

- run `--dry-run` against the current 2026/27 date range
- run twice and confirm the second run reports zero canonical changes
- verify one known player, one traded player, one unresolved position, one postponed fixture, and one corrected provider line
- confirm the existing dashboard still loads and historical datasets remain accessible

## Observability and recovery

- Every run writes a structured summary to `import_runs`.
- The scheduler reports failures, provider fallback, unresolved identities, and hard validation errors.
- Before the first schema migration, copy `data/app.db` to a timestamped backup in `data/backups/`.
- Schema migrations are additive and versioned.
- Recovery restores the last backup or reruns an idempotent import; the importer never deletes the only good database.

## Milestone A exit criteria

Milestone A is complete only when all of the following are true:

- Repeating the same import produces zero canonical changes.
- API-NBA failure followed by Flashscore fallback produces no partial or duplicate API-NBA records.
- Every displayed position is sourced, reviewed, or explicitly unknown; no false `SF` fallback remains.
- Scheduled, final, postponed, and cancelled fixtures can be stored and queried.
- Every final player-game line is linked to canonical player, team, and game records.
- Final team scores reconcile with provider-reported player PTS totals.
- Existing hoopR and Flashscore NBA history is available through normalized game records.
- Import provenance, payload hashes, fallback status, and QA warnings are queryable.
- The 08:00 Africa/Lagos automation and the manual catch-up command use the same tested import path.
- The existing dashboard and all current tests continue to pass.

## Later milestones

### Milestone B: research views

- Daily Slate for fixtures and results.
- Match Center with team totals and player box scores.
- Player Game Log with every appearance and Match Center links.
- Form Timeline, player-vs-opponent history, and team schedule.
- Data Health and import-run history.

### Milestone C: player prediction foundation

- A separate statistical prediction module reads canonical SQLite data and writes versioned forecasts.
- Predict minutes first, then conditional production for points, rebounds, assists, 3PM, and PRA.
- Add timestamped availability evidence—injury status, expected role, and confirmed starter status—when a reliable source
  is available. Missing availability lowers forecast confidence instead of being silently treated as healthy.
- Support rolling-form baseline, regularized regression, and a stronger model only when walk-forward validation justifies it.
- Store immutable pre-tip-off feature snapshots, ranges, probabilities, model versions, and actual results.

### Milestone D: controlled learning and betting research

- Daily incremental learning and weekly full refits.
- Champion/challenger promotion, validation gates, and rollback.
- Prediction-vs-actual, calibration, model-disagreement, and error-analysis views.
- Timestamped user-entered market lines first; odds-provider integration later.
- No automatic wagering or guaranteed-outcome language.

### Milestone E: team intelligence

- Team totals, pace, matchup forecasts, and win probabilities.
- Player-availability effects and team-level calibration.
- Begin only after player models have a meaningful evaluated history.

## Roadmap update: 25 November 2026

The canonical NBA data layer, daily import path, player game-log views, prediction ledger, rolling-form baseline, and
prediction performance panel are now implemented. The next work is deliberately ordered around observed outcomes: a
forecast is not treated as training data until a completed canonical game and player line settle it.

### Immediate execution plan: outcome collection and learning readiness

#### Step 1: automatic post-game settlement

- Run `settlePredictions` after every successful 08:00 `npm run import-nba-daily` promotion, so the previous day's final
  games become actual outcomes without requiring a separate manual prediction command.
- Include `settledPredictions` and the selected provider/fallback state in the import command's structured JSON summary.
- Reconcile unique exact-name/team provider aliases after promotion and report both the promotion-time unresolved count
  and the remaining unresolved count; never auto-merge ambiguous names.
- Keep settlement idempotent: a second import must not rewrite an already recorded actual or increment the count twice.
- Test API-NBA, ESPN schedule, Flashscore fallback, dry-run, and failed-run paths so a failed import never settles against
  uncommitted data.

#### Step 2: cumulative evaluation views

- Implemented in the API and Predictions view: cumulative season scope plus player, date range, model-version,
  confidence-band, and settled/unsettled filters.
- Add an evaluation mode that aggregates all prediction runs for a sport and season, while retaining the existing
  latest-run view for day-to-day inspection.
- Add filters for player, date range, model version, confidence band, and settled/unsettled status.
- Show forecast count, settled count, outcome coverage, PTS/PRA MAE, RMSE, signed bias, interval coverage, confidence
  calibration, and per-player error summaries.
- Make the empty state explicit when completed-game imports have not yet produced settled outcomes; never display fake
  accuracy or a default confidence value.

#### Step 3: versioned training-data export

- Add `npm run export-prediction-training -- --sport basketball --season 2026/27`.
- Export only settled rows, with `actual_recorded_at` and the original pre-tip feature snapshot preserved.
- Include identifiers and timestamps needed for time-safe evaluation: prediction id, run id, game id, player id, game
  date, model name/version, cutoff time, feature values, forecast estimates/ranges, confidence, and actual minutes,
  points, rebounds, assists, threes, and PRA.
- Write JSON Lines and CSV-compatible output to an explicit path; never export API keys or raw provider payloads.
- Record the export schema version so future Python jobs can reject incompatible data rather than silently misreading it.

### Python/ML entry gate

The readiness layer is now implemented: `GET /api/predictions/training-readiness` and the Predictions view report
settled-row volume, per-stat coverage, duplicate/cutoff quality checks, the 50-row minimum, and the 300-row preferred
target. `ml/validate_training_data.py` validates the exported JSONL/CSV without third-party dependencies and supports
`--strict` for automation; it refuses to mark training ready when the gate is not satisfied.

The daily outcome path is now complete even while the free API-NBA plan cannot expose 2026/27: the ESPN fallback looks
back three days, imports completed-game scores and player box scores from the public summary endpoint, and settles
matching predictions in the same run. A separate roster-only refresh now imports official ESPN position evidence without
rewriting game lines. The current 2026/27 canonical snapshot has zero unresolved identities and three players (seven
lines) without a current roster position; those names remain visible for manual review rather than being guessed.

The first Python/ML challenger slice is now implemented. `ml/train_challenger.py` reads the versioned JSONL or CSV
export, extracts only pre-tip-off feature snapshots, trains a fixed ridge-regression challenger, evaluates it against
rolling-form v2 on the newest scheduled-time groups, and writes a report plus optional model artifact. It never
promotes itself; `--strict` fails closed unless the holdout, error, and calibration gates all pass. The current
2026/27 export has 140 settled rows but only three scheduled-time groups, so the challenger is correctly not
promoted yet: the newest group is the holdout and the validation sample is not seasonally diverse enough.

Python begins after the outcome pipeline has accumulated at least 50–100 settled player-game rows for each common target
stat and enough date coverage for a real time-based holdout. A larger target of 300+ settled rows per common segment is
preferred before promoting a model. The Python milestone is:

1. Read the versioned training export with pandas and validate schema, missingness, duplicate ids, and cutoff ordering.
2. Train a challenger model with scikit-learn first; evaluate LightGBM only if the feature volume justifies it.
3. Use walk-forward/time-based splits, never random splits that leak future games into the past.
4. Compare the challenger with `rolling-form v2` on MAE, RMSE, signed bias, interval coverage, and confidence calibration.
5. Store model name/version/config and evaluation metrics; promote only when the challenger improves error without
   materially worsening calibration or coverage.
6. Keep the Node prediction/API/UI contract stable by selecting `rolling-form` or a configured Python model adapter.

The daily handoff is now automatic for the normal NBA import: after canonical promotion and prediction settlement,
`runDailyImport` writes the settled export, runs the validation gate, and trains the challenger when the gate is ready.
The handoff is deliberately non-blocking for canonical data—its `waiting`, `retained`, `eligible`, or `failed` status is
included in the import summary, while an ML or Python failure leaves the successful import intact. Positions-only and
dry-run imports skip the handoff. This makes the next scheduled 08:00 run both an outcome collector and a learning-data
refresh without changing the active champion automatically.

### Implemented slice: player prediction audit history

The player profile now has a prediction-history card backed by `GET /api/predictions/history`. It returns every stored
forecast for the selected canonical player in the requested season, including the model name/version, team and
opponent, forecast ranges, probabilities, actual outcome, and signed error for minutes, PTS, REB, AST, 3PM, and PRA.
Pending forecasts, played-zero outcomes, and did-not-play outcomes remain distinct. DNP rows stay in the audit trail but
do not receive performance errors. The endpoint is player-scoped, validates sport/season/id/limit parameters, and the
profile loader cancels stale requests when the selected player or dataset changes.

The same response now includes compact player-level summaries: MAE/RMSE/bias and interval coverage by metric, recent
played-game errors, per-model scorecards, and same-fixture spreads when distinct model versions disagree. If only one
model version exists, disagreement is explicitly empty rather than inferred from repeated runs of that same model.

The profile renders those summaries as a selectable signed error trend for Minutes, PTS, REB, AST, 3PM, PRA, or the
default PTS/PRA pair, plus an early-signal/stable/watch model-health readout and a disagreement panel. The health label
is deliberately descriptive and sample-aware; it never promotes or replaces the active model.

This is the first audit surface for learning from past predictions. Follow-up work can add charts and model drift alerts,
but it must not promote a Python challenger before the existing time-safe validation gate passes.

### Completed UI reliability fix: preserve view state across refreshes

`public/index.html` now serializes and restores the active sport, tab, live/history dataset, selected player, Match Center
game, prediction filters, and prediction sort direction through `public/view-state.js`. A normal browser refresh keeps
the current supported view, while invalid or unavailable parameters fall back safely.

The implementation:

- Serializes the active sport, tab, live/history dataset, selected player, and Match Center game into URL query parameters.
- Preserves prediction filters and sort direction when practical, with compact parameter names and validated values.
- Reads and validates URL state after live and historical datasets load; falls back safely to Players when a requested view
  is unavailable for the selected sport or dataset.
- Uses `history.replaceState` for ordinary control changes so refresh/back/forward do not create noisy history entries;
  use `pushState` only for intentional navigation such as opening a player or Match Center.
- Keeps the current `?refresh=...` cache-busting parameter harmless and preserves unrelated query parameters.
- Adds browser-contract tests for direct links and reload-equivalent initialization: Basketball → Predictions, Data Health,
  a player profile, and Match Center must reopen on the same view.

Acceptance criteria are met: copying a URL for any supported view opens that view directly, refreshing it stays on that
view, and invalid/stale parameters degrade to a usable Players page without throwing or losing the selected sport
unnecessarily.

### Later product views after the outcome gate

- Player prediction history with actual-versus-forecast charts and model disagreement. The first table-based audit slice
  is complete; charts and disagreement summaries remain follow-up work.
- Daily slate view with fixtures, predicted player lines, confidence, availability evidence, and opponent attack/defence
  ranks. The first version is now implemented in the Predictions view and `GET /api/slate`; it groups the latest run by
  date and fixture, exposes available dates, and keeps settled actuals separate from pending rows.
- Model health view with coverage, calibration drift, recent error, and champion/challenger status. The first version is
  now implemented in the Predictions view and `GET /api/predictions/health`; it reports explicit waiting/watch/blocked/
  healthy evidence states and never promotes a challenger.
- Training-data and import-health view showing the last successful import, settlement lag, unresolved lines, and export
  schema version.
- Market research view using timestamped user-entered lines first; odds-provider integration is later and remains separate
  from model truth.

### Implemented slice: daily research slate

The Predictions view now has a bounded daily workflow for betting research. `GET /api/slate` selects the latest forecast
run for the requested season, returns the available forecast dates, and groups rows by fixture. Each game includes home and
away scores/status, team attack and defence ranks plus PPG/points-allowed context, forecast counts, availability flags,
and settled/pending counts. Forecast rows retain the projected minutes/PTS/REB/AST/3PM/PRA structures, confidence,
availability evidence, and actual outcome when settlement has occurred.

The UI intentionally complements rather than duplicates the sortable full prediction ledger: the slate is for deciding what
to research today, while the ledger and evaluation panels remain the detailed audit surfaces. A date selector reloads the
same API contract, and the slate uses the existing canonical player profile links for drill-down.

### Implemented slice: model health

The Predictions view now has a model-health card backed by `GET /api/predictions/health`. It combines the active
Champion's settled coverage, MAE, RMSE/bias, interval coverage, a recent settled-row error window, the training-data
readiness gate, and the local Python Challenger report when available. Health states are deliberately descriptive:
`waiting` means there are no settled outcomes yet, `watch` means a metric or challenger gate needs attention, `blocked`
means training-data quality checks fail, and `healthy` means the observed thresholds are clear. The Challenger remains a
comparison artifact until the documented time-based holdout and calibration gates pass.

### Implemented slice: daily learning handoff

The scheduled import now completes the outcome-to-learning loop in one audited path. Once final-game lines settle
predictions, the importer exports the complete settled training set, validates row volume and data quality with the
Python gate, and trains a challenger only when the minimum threshold is met. Reports are retained under
`data/models/`, surfaced as `learning.status` in the import JSON, and never auto-promote a model. A failed Python job is
non-blocking and remains visible for the next run; the canonical import and settled outcomes are preserved.

### Promotion and safety gates

- Do not call a forecast a pick, edge, or guaranteed outcome.
- Do not train on unsettled rows, future data, or post-tip-off fields.
- Do not promote Python/ML based on one hot streak; require the documented time-based holdout and calibration checks.
- Preserve the last good canonical dataset and the current champion model when imports or model jobs fail.
