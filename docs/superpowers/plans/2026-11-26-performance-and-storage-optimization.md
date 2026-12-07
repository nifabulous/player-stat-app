# Performance and Storage Optimization Implementation Plan

**Goal:** Make Player Stat Lab faster, smaller on disk, and safer to operate during daily imports without changing the visible product behavior.

**Architecture:** Keep the current focused browser and prediction modules. Add a small HTTP delivery layer for compression, fingerprinted caching, and request timing; add server-side pagination and date filtering at the query boundary; keep raw provider payloads subject to explicit retention rather than silently deleting them. Use tests at each boundary and preserve the existing classic-script browser boot order until the deferred module migration is approved.

**Tech Stack:** Node.js `http`, Node `zlib`, better-sqlite3, browser Fetch API, Node test runner, npm lockfile.

## Global Constraints

- Do not delete or overwrite backups, raw datasets, or user data without explicit approval.
- Keep every source file under the existing 650-line architecture budget.
- Preserve refresh-safe URL state and existing API response fields unless a new optional field is added.
- Use built-in Node modules where possible; do not add a runtime dependency for compression or caching.
- Keep the app usable with the current local server command: `npm start`.

---

### Task 1: Add safe storage visibility and retention configuration

**Files:**
- Create: `scripts/storage-report.js`
- Create: `scripts/storage-retention.js`
- Modify: `package.json`
- Test: `test/storage.test.js`
- Docs: `docs/architecture.md`

**Interfaces:**
- `scripts/storage-report.js` prints filesystem free bytes, database size, backup sizes, raw dataset sizes, and a warning when free space is below 1 GB.
- `scripts/storage-retention.js --dry-run` lists candidate backups and artifacts only; without `--dry-run` it still requires explicit `--keep` and `--target` paths and refuses broad directories.
- `npm run storage:report` is read-only. No command deletes by default.

- [x] Write tests that assert the report identifies the database, backup directory, and free-space warning, and that retention dry-run never mutates files.
- [x] Implement the report using `fs.statSync`, `fs.readdirSync`, and `fs.statfsSync` when available; show byte counts and human-readable values.
- [x] Implement dry-run retention listing with explicit validated file targets and a refusal for directory-wide deletion.
- [x] Add package scripts `storage:report` and `storage:retention:dry-run`.
- [x] Run the storage tests and `npm run storage:report`.
- [x] Document that old backups require an explicit user-approved retention run.

### Task 2: Add compressed HTTP responses and safe cache headers

**Files:**
- Modify: `server/index.js`
- Create: `server/http-response.js`
- Test: `test/http-response.test.js`
- Modify: `test/api.test.js`

**Interfaces:**
- `createResponseWriter(req, res)` negotiates Brotli, gzip, or identity encoding for text responses larger than 1 KB.
- `send(res, status, body, type, options)` preserves current JSON and error behavior while adding `content-encoding`, `vary`, `etag`, and configurable cache headers.
- Static assets use immutable caching only when explicitly marked immutable; API responses remain short-lived or no-store as appropriate.

- [x] Write tests for Brotli negotiation, gzip fallback, identity responses, `Vary: Accept-Encoding`, and conditional `304` responses.
- [x] Implement the response writer with Node `zlib` and an ETag derived from the uncompressed body.
- [x] Mark Motion and versioned/static module responses cacheable; keep HTML and mutable API responses `no-store`.
- [x] Update API tests to assert compressed responses can be decoded and preserve JSON payloads.
- [x] Run focused API tests and measure `/api/dataset`, `/api/predictions`, and `/api/slate` before/after.

### Task 3: Reduce prediction and history payload work

**Files:**
- Modify: `server/prediction-queries.js`
- Modify: `server/research-queries.js`
- Modify: `server/index.js`
- Modify: `public/app/prediction-panels.js`
- Modify: `public/app/profile.js`
- Test: `test/prediction-queries.test.js`
- Test: `test/research-queries.test.js`

**Interfaces:**
- Prediction list queries accept `offset`, `limit`, `date`, `teamId`, and `playerId` filters while retaining existing defaults.
- Daily slate queries filter the selected date in SQL and return available dates separately.
- Player game logs use SQL `LIMIT/OFFSET`; recent-form rows remain available without loading the full season into memory.

- [x] Write tests for date-filtered prediction rows, bounded pagination metadata, and player game-log pagination.
- [x] Add validated query parameters to the HTTP routes with existing upper bounds.
- [x] Push filtering and pagination into SQL, preserving sort order and current response shapes.
- [x] Change the prediction UI to render bounded 50-row pages with next/previous controls.
- [x] Change profile game-log loading to use the requested page and keep recent form bounded to five rows.
- [x] Run query, API, and browser tests; compare payload sizes against the baseline.

### Task 4: Lazy-load view-specific browser modules and avoid duplicate fetches

**Files:**
- Modify: `public/index.html`
- Modify: `public/app/bootstrap.js`
- Modify: `public/app/runtime.js`
- Create: `public/app/module-loader.js`
- Test: `test/api.test.js`
- Test: `test/view-state.test.js`

**Interfaces:**
- `loadAppModule(name)` loads an allowlisted browser module once and returns its promise.
- The initial shell loads only shared core/views, runtime, module-loader, and bootstrap code; prediction, history, profile, and Match Center modules load on demand.
- Existing global functions remain available after their module is loaded.

- [x] Defer all external browser scripts so parsing is not blocked by feature code.
- [x] Render only the active view during navigation and cap large prediction tables to a bounded page.
- [x] Run full API/static tests and Playwright smoke paths for Players, History, Predictions, Profile, and Match Center.
- [x] Add an allowlisted dynamic module loader that preserves the existing classic-script globals while loading feature dependency chains once.
- [x] Prepare the requested feature before initial URL restoration or in-app navigation, including football Match Center datasets.
- [x] Add static/API contract tests for the loader and run browser smoke paths for direct URLs and view transitions.

### Task 5: Add query indexes and SQLite runtime tuning

**Files:**
- Create: `server/migrations/006-performance-indexes.sql`
- Modify: `server/db.js`
- Test: `test/db-performance.test.js`
- Docs: `docs/architecture.md`

**Interfaces:**
- Migration adds only additive indexes for observed query patterns.
- Database initialization sets a busy timeout and uses WAL only when the database is writable and storage headroom is sufficient.
- Existing migrations remain idempotent.

- [x] Add indexes for prediction run/date ordering and game-line player/date lookup, avoiding duplicate existing indexes.
- [x] Add conservative SQLite pragmas with no destructive vacuum.
- [x] Run DB tests and query checks for prediction list, slate, player log, and game center queries.

### Task 6: Make imports and prediction runs incremental

**Files:**
- Modify: `server/providers/http.js`
- Modify: `server/import-nba-daily.js`
- Modify: `server/run-predictions.js`
- Create: `server/import-run-policy.js`
- Test: `test/import-run-policy.test.js`
- Docs: `docs/architecture.md`

**Interfaces:**
- Import policy returns unchanged, changed, and new records based on provider payload hashes.
- Prediction runs accept an optional affected-game set and skip already-settled unchanged rows.
- Existing CLI commands remain valid without the new options.

- [x] Write tests for unchanged payload suppression, changed payload updates, and affected-game prediction selection.
- [x] Implement hash-based import decisions using canonical source observations.
- [x] Limit prediction generation and settlement to affected games when the importer provides them.
- [x] Run import and prediction suites plus a dry-run CLI smoke test.

### Task 7: Reproducible dependency and performance documentation

**Files:**
- Create: `package-lock.json`
- Modify: `README.md`
- Modify: `docs/architecture.md`
- Modify: `package.json`

**Interfaces:**
- `npm ci` installs the exact dependency tree.
- README documents storage reporting, retention safety, API compression, and performance smoke commands.

- [x] Generate the lockfile with `npm install --package-lock-only --ignore-scripts`.
- [x] Validate the lockfile with `npm ci --ignore-scripts --no-audit --no-fund --dry-run` after confirming disk space.
- [x] Add scripts for performance smoke checks and document expected baseline metrics.
- [x] Run the full test suite, architecture check, syntax checks, and browser smoke test.

## Follow-up optimization pass

These follow-ups were approved after the first implementation pass. They keep the
current browser architecture stable while reducing work on the most expensive
daily view and making delivery/storage behavior measurable and reversible.

### Task 8: Collapse and lazily hydrate the daily research slate

- [x] Render each game as a closed native disclosure card by default.
- [x] Hydrate the per-team forecast tables only after the user opens a game.
- [x] Keep the full-forecast navigation action inside the hydrated card.

### Task 9: Add repeatable endpoint performance budgets

- [x] Define generous latency, transfer-size, and decoded-size budgets for the
  status, dataset, prediction, and slate endpoints.
- [x] Make `npm run performance:smoke` report violations and exit non-zero when a
  budget is exceeded.
- [x] Cover both passing and failing budget checks with unit tests.

### Task 10: Fingerprint static assets for immutable browser caching

- [x] Compute a short public-asset fingerprint at server startup.
- [x] Add the fingerprint to local script and stylesheet URLs in the served page.
- [x] Make versioned assets immutable while keeping unversioned direct requests
  on the short revalidation policy.
- [x] Make lazy-loaded feature modules use the page fingerprint too.

### Task 11: Short-cache stable read APIs

- [x] Cache dataset reads for 30 seconds with stale-while-revalidate.
- [x] Cache historical snapshots, football match datasets, match detail, and
  player photos for five minutes.
- [x] Keep mutable status, prediction, slate, and import-health responses
  revalidated separately.

### Task 12: Make retention policy recoverable and explicit

- [x] Keep dry-run as the default behavior.
- [x] Require `--apply`, a positive `--keep`, and exact `.db` backup targets for
  a mutation.
- [x] Move selected backups into a timestamped retention archive instead of
  deleting them, so the operation is recoverable.
- [x] Reject directories, files outside `data/backups`, protected newest backups,
  and non-backup targets.

### Deferred next milestone: native ES modules and bundler delivery

- [ ] Replace the current classic-script globals with native ES modules after
  the current lazy-loader path has been observed in production-like use.
- [ ] Evaluate a small bundler (for example, esbuild or Vite) only when the
  measured module count, cache invalidation, or code-splitting benefit justifies
  the build pipeline.
- [ ] Preserve direct deep-link/Back/Forward behavior and the 650-line module
  boundary during the migration.

## Self-review

- Storage growth is covered without destructive defaults.
- Large API payloads are addressed through compression, filtering, and pagination.
- Initial browser work is reduced through deferred scripts, active-view rendering, bounded tables, collapsed daily slate
  cards, and an allowlisted dynamic loader that caches feature modules after first use.
- Database query and SQLite runtime tuning are additive and reversible.
- Daily import and prediction computation become incremental.
- Reproducible installs are covered by a lockfile.
