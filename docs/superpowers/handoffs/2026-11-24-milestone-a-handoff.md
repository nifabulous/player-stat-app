# Milestone A handoff

**Date:** 24 November 2026
**Status:** Canonical NBA data foundation operational; hoopR raw-match backfill remains pending source re-import.

## Verified

- `npm test`: 119 passed, 0 failed.
- `http://localhost:3000/`: HTTP 200.
- `GET /api/status`: HTTP 200.
- `GET /api/dataset?sport=basketball`: HTTP 200.
- NBA 2026/27 canonical games: 257.
- Flashscore provider game observations: 257.
- Canonical player-game lines: 5,750.
- Legacy basketball players with fabricated `SF`: 0.
- Legacy basketball players with explicit unknown `UN`: 481.
- Shai Gilgeous-Alexander: age 28, 17 game lines, provider points retained, position rendered unknown (`—`).
- Repeating the same 2026/27 backfill: zero canonical game changes and zero player-line changes.
- Scheduled automation: `nba-26-27-daily-import`, active at 08:00 `Africa/Lagos`.

## Backup and recovery

The pre-migration database backup is:

`data/backups/app.db-2026-11-24T19-39-25-941Z.db`

An additional recoverable copy was created before correcting the game identity window:

`data/backups/app.db-before-identity-rebuild-2026-11-24.db`

## Provider state

The configured API-NBA account currently rejects 2026/27 access on its plan. The daily command records the failed API
attempt and requires a fresh permitted Flashscore capture for fallback; it does not use the stale 257-game snapshot as a
daily result.

The existing hoopR datasets 2019/20–2025/26 remain intact as historical snapshots. Their stored rows contain aggregate
season/opponent data but no raw `matches` array, so the canonical backfill reports them as skipped until those seasons
are re-imported from the original hoopR player-game-log releases. No synthetic games were created.

## Operational entry points

```sh
npm run import-nba-daily -- --source auto --season 2026
npm run import-nba-daily -- --source auto --season 2026 --dry-run
npm run backfill-nba-canonical -- --dataset-id 49
npm run rebuild-basketball-history -- 2026/27
```

## Review fixes applied

- Canonical promotion now rebuilds the basketball compatibility read model in the same transaction, so a successful
  daily import refreshes the dashboard immediately while rollback preserves the last good view.
- API-NBA daily fetches now receive existing game-source hashes and skip unchanged final-game statistics; positions-only
  runs explicitly refresh player evidence.
- Name-based player fallback now requires one compatible team-and-season context and leaves unsafe matches unresolved.
- `--positions-only` updates position evidence without replacing player-game lines, and the canonical read model uses
  stronger position evidence when a line itself has no position.
- Corrected-game counters no longer double-count a single score/payload correction; canonical rebuilds use a joined player
  query instead of one name query per line.
- Verification after the fixes: `npm test` — 126 passed, 0 failed; local `/`, `/api/status`, and basketball dataset
  endpoints returned HTTP 200.

## Milestone B implementation

- Added additive research indexes in migration 2 and read-only canonical query functions for NBA player game logs and Match
  Center responses.
- Added validated `GET /api/players/:playerId/games` and `GET /api/games/:gameId` routes with strict season/pagination/id
  validation and `cache-control: no-store`.
- Added live-basketball profile recent form, paginated game log, previous/upcoming team fixtures, and Match Center navigation.
  Football and aggregate-only historical profiles remain summary-only.
- Verification after implementation: `npm test` — 134 passed, 0 failed; `node --check server/index.js` passed; focused
  migration/query/API tests passed.
- The local database reports migration 2, 257 canonical NBA 2026/27 games, and 5,750 canonical player-game lines. Live
  read-surface smoke checks should resolve a canonical Shai player ID and game ID before calling both new routes.

## Post-review corrections

- Live/partial games no longer receive a fabricated W/L result; result labels are computed only for final games.
- Match Center lookup is explicitly scoped to canonical basketball/NBA games, so football or unrelated game IDs return
  not found.
- Match Center source links now allow only `http:` and `https:` URLs before rendering them as anchors.
- Detail and Match Center requests are aborted and invalidated when sport or dataset context changes, preventing stale
  responses from repopulating the new view.
- Player game-log pagination is wired end-to-end with offset-aware caching and Previous/Next controls for logs over 50
  rows.
- Live basketball profiles now label the aggregate summary card separately from the canonical game-log Recent form card.
- Final verification: `npm test` — 139 passed, 0 failed; both server files pass `node --check`; the inline browser
  JavaScript compiles; live browser smoke checks confirmed the basketball Match Center tab, Shai's Aggregate form and
  Recent form sections, and football's hidden Match Center tab.

## Data Health and import history

- Added read-only `GET /api/data-health?limit=20`, sourced from canonical game/source tables and import-run metadata.
- Added a Data health dashboard tab with per-sport canonical coverage, source freshness, recent import runs, fallback
  lineage, unresolved identity counts, unknown positions, missing final-score warnings, and import warning summaries.
- Structured importer warnings are grouped by type and count so large runs remain readable instead of rendering one row
  per raw warning object.
- Final verification: focused Data Health/API tests passed; the live tab loaded at `http://localhost:3000/` with 257
  canonical basketball games, 5,750 player-game lines, source freshness, recent runs, and bounded warnings visible.

## Milestone C first slice: forecast ledger and settlement

- Added migration 3 with versioned `prediction_runs`, immutable `player_predictions`, and
  `player_availability_evidence` tables. Forecast rows retain the cutoff, recent-game feature snapshot, uncertainty
  ranges, threshold probabilities, model version, and later-settled actuals.
- Added the deterministic `rolling-form` basketball baseline. It uses weighted recent canonical player lines, minutes
  and availability evidence, opponent context, and a two-game horizon. It is intentionally a transparent baseline for
  backtesting before introducing a more complex model.
- Added `npm run predict -- --sport basketball --season 2026/27 --horizon 2`, which settles completed predictions before
  generating the next run, plus `GET /api/predictions` and the live Predictions tab.
- Availability evidence can be written through the prediction module and is reflected in each feature snapshot and
  confidence score. Actuals use canonical final game/player lines; same-day ESPN `out` snapshots can settle a missing
  box-score row as an explicitly labeled DNP, while unexplained missing rows remain pending.
- The current implementation is a Node baseline because the app already runs on Node 24 with SQLite and zero runtime
  dependencies. A later Python adapter is recommended for walk-forward regression, calibration, and model comparison
  once the historical prediction ledger is large enough; the UI/API contract should remain unchanged.
- Verification after implementation: `npm test` — 148 passed, 0 failed; prediction/server syntax checks and inline
  browser JavaScript compilation passed. The browser smoke check should confirm the Predictions tab against the live
  server before handoff.
