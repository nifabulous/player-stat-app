# Full Review Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve every actionable security, data-integrity, ML-evaluation, performance, storage, and visual issue identified in the full project review without fabricating provider data.

**Architecture:** Keep the current Node/SQLite application boundaries, but move shared validation and filesystem/network safety into focused helpers. Make prediction evaluation operate on one canonical player-game-model outcome, keep DNP outcomes explicit, and add walk-forward evaluation in the Python challenger without introducing a heavy ML dependency. Treat provider-missing fields as null and expose honest UI fallbacks.

**Tech Stack:** Node.js 22 `node:sqlite`, built-in `node:test`, Python 3 standard library, HTML/CSS/vanilla browser modules.

## Global Constraints

- No provider secret is logged, forwarded across redirects, or exposed in response bodies.
- Missing statistics remain `null`/`n/a`; zero is only used for an observed zero.
- Automatic identity reconciliation may only merge high-confidence, auditable identities; ambiguous names remain unresolved.
- Dry runs and failed post-processing must never trigger a second provider import over committed data.
- All prediction metrics are deduplicated by player-game-model and use explicit played/DNP semantics.
- Network and subprocess work has bounded timeouts; static assets remain cacheable and API responses remain revalidated.
- Existing API contracts and current 384-test behavior remain compatible unless a test explicitly captures the corrected contract.

---

### Task 1: Harden HTTP request boundaries and outbound fetches

**Files:**
- Modify: `server/index.js`
- Modify: `server/providers/http.js`
- Modify: `server/providers/espn-injuries.js`
- Modify: `server/providers/espn-schedule.js`
- Modify: `server/providers/api-nba-daily.js`
- Test: `test/http.test.js`
- Test: `test/providers.test.js`

- [x] Add regression tests for malformed request targets, rejected hosts, database exceptions, provider redirects, and fetch timeouts.
- [x] Run the focused tests and confirm they fail for the current implementation.
- [x] Add a localhost-only host check, safe URL parsing, and a top-level request try/catch that returns JSON 400/500 without terminating the process.
- [x] Add bounded `AbortSignal.timeout`/controller support and `redirect: 'error'` to provider fetches while preserving injectable `fetchImpl` test hooks.
- [x] Run focused HTTP/provider tests, then the full suite.

### Task 2: Preserve null semantics for football and basketball derived metrics

**Files:**
- Modify: `public/app/core.js`
- Modify: `server/dataset.js` if server-side derived fields need the same guard
- Test: `test/golden.test.js`
- Test: `test/api.test.js`

- [x] Add tests showing missing xG/xA, zero-minute, zero-attempt, and missing denominator values render `n/a`, never `0.00` or a fabricated difference.
- [x] Run the focused tests and observe the expected failures.
- [x] Introduce finite/null-safe rate helpers and update all derived football and basketball metric formulas to return `null` when required inputs are absent or denominators are zero.
- [x] Run focused tests and the full suite.

### Task 3: Make identity reconciliation conservative and auditable

**Files:**
- Modify: `server/identity-review.js`
- Modify: `server/import-nba-daily.js`
- Modify: `data/player-alias-overrides.json` only if an existing reviewed override is required
- Test: `test/identity-review.test.js`
- Test: `test/import-nba-daily.test.js`

- [x] Add a regression fixture for distinct same-team names such as `Bo Smith` and `Al Smith` and assert no merge occurs.
- [x] Run the focused identity tests and confirm the unsafe matcher fails the new test.
- [x] Require matching first-name identity evidence or an explicit reviewed override for near-name merges; record a `review-required` result instead of deleting a canonical player when evidence is ambiguous.
- [x] Stop the daily import from invoking broad near-name merges automatically; keep reviewed aliases and unique exact name/team reconciliation automatic.
- [x] Add an audit-safe merge path that checks all foreign-key conflicts before mutation and runs the merge in a transaction.
- [x] Run identity/import tests and the full suite.

### Task 4: Make imports idempotent across promotion and post-processing

**Files:**
- Modify: `server/import-nba-daily.js`
- Modify: `server/promote-nba-batch.js`
- Modify: `server/canonical-store.js`
- Modify: `server/backfill-nba-canonical.js`
- Test: `test/import-nba-daily.test.js`
- Test: `test/promote-nba-batch.test.js`

- [x] Add a regression test where promotion commits and a later reconciliation/learning hook throws; assert the committed run is terminal success-with-warning and no provider fallback starts.
- [x] Add dry-run tests for daily and historical backfill paths asserting no canonical writes and no `running` import rows remain.
- [x] Run the focused tests and confirm failures.
- [x] Track the promotion commit boundary separately from post-processing; after commit, record warnings without retrying another provider; before commit, retain failure/fallback behavior.
- [x] Centralize terminal import-run finalization and add a warning-bearing success summary without exposing secrets.
- [x] Ensure dry-run paths validate only, finish their run, and do not consume live request budgets.
- [x] Run focused tests and the full suite.

### Task 5: Make SQLite backups consistent and stop unnecessary database copies

**Files:**
- Modify: `server/migrations.js`
- Modify: `server/db.js`
- Modify: `server/import-basketball-positions.js`
- Modify: `scripts/storage-retention.js`
- Modify: `.gitignore`
- Test: `test/migrations.test.js`
- Test: `test/storage.test.js`
- Test: `test/import-basketball-positions.test.js`

- [x] Add tests for a WAL-consistent backup, no backup when a positions import makes no changes, and explicit retention/archive behavior.
- [x] Run focused tests and confirm failures.
- [x] Replace raw WAL file copying with a SQLite-consistent snapshot (`VACUUM INTO`/checkpoint-backed fallback) and close temporary handles safely.
- [x] Make positions import take a backup only when it will mutate the database, and make the CLI dry-run/read-only path explicit.
- [x] Add a retention command mode that can delete only explicitly approved archived backups after verification, while keeping the current safe default dry-run behavior.
- [x] Ignore generated backups, exports, models, output, and Playwright state in `.gitignore`; document the recoverable archive path.
- [x] Run focused storage tests and the full suite.

### Task 6: Correct prediction outcome identity and model versioning

**Files:**
- Modify: `server/prediction-core.js`
- Modify: `server/prediction-training.js`
- Modify: `server/prediction-evaluation.js`
- Modify: `server/prediction-queries.js`
- Modify: `server/prediction-health.js`
- Modify: `server/run-predictions.js`
- Test: `test/prediction-training.test.js`
- Test: `test/prediction-history.test.js`
- Test: `test/prediction-learning.test.js`

- [x] Add tests proving training/evaluation use one row per player-game-model, score settled DNPs separately, exclude DNPs from played-stat MAE, and distinguish model versions.
- [x] Run focused prediction tests and confirm failures.
- [x] Bump the rolling-form version to a new immutable label and include an algorithm/config fingerprint in run metadata.
- [x] Deduplicate season evaluation by `(modelName, modelVersion, playerId, gameId)` using the latest cutoff/generation, while retaining all raw runs for audit history.
- [x] Expose DNP counts and played counts separately in all metric summaries; never use a DNP zero as a played stat.
- [x] Include model version and algorithm name in health/history projections and UI labels.
- [x] Run focused tests and the full suite.

### Task 7: Fix opportunity, injury, and minutes modeling inputs

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `server/injury-reports.js`
- Modify: `server/prediction-evaluation.js`
- Test: `test/predictions.test.js`
- Test: `test/espn-injuries.test.js`

- [x] Add tests showing recent minutes ignore DNP rows, unknown starter state is not treated as bench, and a cleared injury snapshot returns to available/unknown.
- [x] Run focused tests and confirm failures.
- [x] Filter recent lines to played rows for minutes and rolling production; keep DNP rows only for availability/outcome accounting.
- [x] Preserve `starter: null` as unknown and calculate starter rates from known starts only.
- [x] When importing a new injury snapshot, close stale active reports for players absent from the current snapshot and write availability evidence for future games.
- [x] Clamp challenger and production estimates to non-negative values before intervals/probabilities.
- [x] Run focused tests and the full suite.

### Task 8: Add walk-forward and uncertainty-aware ML evaluation

**Files:**
- Modify: `ml/train_challenger.py`
- Modify: `ml/validate_training_data.py`
- Modify: `server/prediction-learning.js`
- Modify: `README.md`
- Test: `test/ml-challenger.test.js`
- Test: `test/prediction-learning.test.js`

- [x] Add Python tests/fixtures for multiple chronological folds and assert each fold trains only on rows before its validation cutoff.
- [x] Run the focused Python/Node tests and confirm failure.
- [x] Replace the single five-game holdout gate with configurable walk-forward folds, minimum fold/group counts, and game-level bootstrap confidence intervals for MAE deltas.
- [x] Keep the plain rolling-form baseline in every fold and require challenger improvement across the configured metrics and calibration guardrails.
- [x] Report fold sizes, bootstrap intervals, leakage checks, and promotion reasons in the model report.
- [x] Keep LightGBM out until the documented sample threshold is reached.
- [x] Run ML tests and the full suite.

### Task 9: Reduce dataset, history, prediction, and image costs

**Files:**
- Modify: `server/rookies.js`
- Modify: `server/index.js`
- Modify: `public/app/prediction-panels.js`
- Modify: `server/player-photos.js`
- Modify: `server/prediction-evaluation.js`
- Test: `test/rookies.test.js`
- Test: `test/performance-smoke.test.js`
- Test: `test/player-photos.test.js`

- [x] Add tests proving prior-season rookie data is cached, prediction pagination defaults to a bounded page, images use an appropriately sized URL, and performance endpoints remain within budget.
- [x] Run focused performance tests and confirm failures.
- [x] Cache parsed prior-season JSON by database/import identity and invalidate only when the source changes.
- [x] Change the Predictions view to request a bounded page with explicit pagination metadata and load additional pages on demand.
- [x] Move season accuracy aggregation to a bounded/deduplicated query path and load history after the URL-selected sport has painted.
- [x] Request 120px/240px headshots rather than 600px assets where the provider supports a size parameter.
- [x] Run focused performance tests and the full suite.

### Task 10: Resolve visual consistency and interaction issues

**Files:**
- Modify: `public/index.html`
- Modify: `public/app/core.js`
- Modify: `public/app/prediction-panels.js`
- Modify: `public/app/match.js`
- Modify: `public/styles/components.css`
- Modify: `public/styles/app.css`
- Test: `test/player-views.test.js`
- Test: `test/predictions.test.js`

- [x] Add markup tests for no transient Football label on basketball links, no decorative middle dots/en dashes, consistent date formatting, whole-row slate toggles, and simplified Match Center rows.
- [x] Run focused UI tests and confirm failures.
- [x] Derive the sport toggle from URL state before the first render and remove transient hardcoded labels.
- [x] Replace decorative `·`, en dash, and range glyphs with the app’s saved plain-language separators; use one date formatter everywhere.
- [x] Make the whole slate row toggleable and keep the forecast count in a stable end-aligned area on desktop/mobile.
- [x] Remove repeated Match Center date/Lineup/Open controls while retaining one accessible row action.
- [x] Normalize KPI tiles across sports and add basketball KPI tiles where data exists.
- [x] Run focused UI tests and the full suite.

### Task 11: Documentation, configuration, and final verification

**Files:**
- Modify: `README.md`
- Modify: `.env.example`
- Modify: `.gitignore`
- Create: `docs/operations/full-review-remediation.md`

- [x] Document timeout, redirect, backup, retention, identity-review, model-version, walk-forward, and pagination settings.
- [x] Add the safe `.env` permission check and generated-data cleanup commands.
- [x] Run `npm test`, `npm run architecture:check`, `npm run performance:smoke`, Python validation/training smoke tests, and browser smoke checks against `http://localhost:3000`.
- [x] Re-read this plan and report any intentionally provider-dependent items instead of claiming unsupported data is implemented.
