# Market, Team Model, and Prediction Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an auditable bookmaker-market layer, team/match projections, correlated Same Game Multi research output, calibration/backtesting metrics, and automatic complete daily forecasts without coupling the core model to Stake page scraping.

**Architecture:** Store timestamped provider-neutral market snapshots in SQLite. Join only pre-cutoff lines to player/team forecasts, normalize two-way vig, and calculate edge/EV as derived comparison features. Keep actual outcomes as ML labels. Add a compact team/match projection module and a deterministic correlated simulation helper for SGM research. Run target-date forecasts after the daily NBA import, while keeping the CLI overrideable.

**Tech Stack:** Node.js CommonJS, native `node:sqlite`, SQLite migrations, vanilla browser JavaScript, Node test runner, existing Python challenger export.

## Global Constraints

- Never scrape or place bets through Stake; accept explicit JSON/CSV market imports only.
- Never use post-tipoff odds or actual outcomes as pregame features.
- Missing odds and sparse stats remain `null`, never fabricated as zero.
- Existing prediction runs and historical rows remain readable and evaluable.
- Same Game Multi output is research-only and uses joint simulation, not independent-leg multiplication.
- Tests are written and observed failing before production implementation.

## Tasks

### Task 1: Market math and persistence boundary

**Files:**
- Create: `server/migrations/009-market-lines.sql`
- Create: `server/market-lines.js`
- Create: `server/market-math.js`
- Create: `test/market-lines.test.js`
- Modify: `test/migrations.test.js`

**Interfaces:**
- `normalizeTwoWayOdds(overOdds, underOdds)` returns `{overProbability, underProbability, overround}` or `null`.
- `marketEdge({modelProbability, odds, line, estimate, capturedAt, cutoffAt})` returns vig-adjusted probability, edge, EV, and stale status.
- `importMarketLines(db, {provider, capturedAt, rows, now})` validates and inserts immutable rows.
- `listMarketLines(db, {gameId, playerId, teamId, market, before})` returns latest pre-cutoff snapshots.

- [x] Write failing tests for vig normalization, invalid odds, immutable snapshots, identity validation, and cutoff filtering.
- [x] Run `node --test test/market-lines.test.js test/migrations.test.js` and observe the expected missing-module/schema failures.
- [x] Add migration/table/indexes and minimal importer/math implementation.
- [x] Re-run focused tests and then refactor only while green.

### Task 2: Market-aware player forecasts and API

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `server/prediction-queries.js`
- Modify: `server/index.js`
- Modify: `test/predictions.test.js`
- Create: `test/market-api.test.js`

**Interfaces:**
- Prediction feature snapshots carry `markets` keyed by market name when a pre-cutoff line exists.
- `GET /api/markets` validates sport/season/game/player/team/market filters and returns normalized lines plus edge/EV.
- `GET /api/predictions` and `/api/slate` expose market comparison fields without changing existing forecast shapes.

- [x] Write failing tests for pre-cutoff joining, post-cutoff exclusion, API validation, and null market behavior.
- [x] Run focused tests and confirm failure.
- [x] Join latest eligible lines during forecast generation and expose the read-only endpoint.
- [x] Run focused prediction/API tests and refactor while green.

### Task 3: Team and match projections

**Files:**
- Create: `server/team-prediction.js`
- Modify: `server/prediction-generation.js`
- Modify: `server/index.js`
- Create: `test/team-prediction.test.js`

**Interfaces:**
- `projectTeamMarkets(db, {gameId, season, cutoffAt})` returns team points, match total, threes, steals, blocks, and turnovers estimates with ranges.
- Team projections use season-to-date team/player aggregates, pace proxy, opponent context, and available market lines only as comparison features.
- `GET /api/team-predictions` returns both sides and match projections for a scheduled game.

- [x] Write failing tests for team aggregation, missing-stat nulls, opponent adjustment, and route validation.
- [x] Run focused tests and confirm failure.
- [x] Implement the projection module and endpoint.
- [x] Run focused tests and refactor while green.

### Task 4: Correlated Same Game Multi simulation

**Files:**
- Create: `server/same-game-multi.js`
- Modify: `server/index.js`
- Create: `test/same-game-multi.test.js`

**Interfaces:**
- `simulateSameGameMulti(legs, {iterations, seed})` returns joint probability, fair odds, and leg diagnostics.
- `GET /api/same-game-multi` remains read-only research output: it accepts canonical forecast/market identifiers and never places a bet.

- [x] Write failing tests for deterministic seeded output, correlated legs, invalid legs, and no-market behavior.
- [x] Run focused tests and confirm failure.
- [x] Implement seeded simulation with shared game-total/pace shocks and bounded iterations.
- [x] Run focused tests and refactor while green.

### Task 5: Calibration, backtesting, and challenger features

**Files:**
- Modify: `server/prediction-evaluation.js`
- Modify: `server/prediction-health.js`
- Modify: `server/prediction-training.js`
- Modify: `ml/train_challenger.py`
- Create: `test/prediction-calibration.test.js`

**Interfaces:**
- Evaluation reports Brier score, reliability buckets, market edge buckets, and closing-line value when settled lines exist.
- Training rows carry pre-cutoff market features as nullable additions while preserving the existing schema/readiness gates.
- Challenger validation keeps strict chronological holdouts and treats market fields as nullable features.

- [x] Write failing tests for reliability buckets, Brier score, market-feature leakage, and schema-version output.
- [x] Run focused tests and confirm failure.
- [x] Implement metrics/export/challenger support without weakening existing gates.
- [x] Run Python compile and focused evaluation/training tests.

### Task 6: Daily automation and complete-slate defaults

**Files:**
- Create: `server/prediction-schedule.js`
- Modify: `server/import-nba-daily.js`
- Modify: `server/run-predictions.js`
- Modify: `README.md`
- Create: `test/prediction-schedule.test.js`

**Interfaces:**
- `nextLocalCalendarDate(now, timeZone)` returns the next date in `YYYY-MM-DD`.
- Successful daily NBA imports generate a target-date prediction run for the next local calendar date, unless positions-only or dry-run.
- `--date` remains an explicit override; no-date CLI defaults to tomorrow for complete coverage.

- [x] Write failing tests for timezone-safe next-date calculation, dry-run/positions-only skips, and automatic target-date generation.
- [x] Run focused tests and confirm failure.
- [x] Wire generation as a non-blocking post-promotion step with explicit result/error reporting.
- [x] Run import/prediction tests and update operational documentation.

### Task 7: UI and live verification

**Files:**
- Modify: `public/app/prediction-panels.js`
- Modify: `public/app/core.js`
- Modify: `public/index.html`
- Modify: `test/api.test.js`

**Interfaces:**
- Forecast and slate tables show market line, model probability, edge, EV, and team/match projections where available.
- SGM research panel shows joint probability and clearly labels results as non-executing analysis.

- [x] Write failing API/static tests for market columns, team projections, and SGM panel hooks.
- [x] Run focused tests and confirm failure.
- [x] Implement accessible, null-safe UI additions.
- [x] Run full `npm test`, restart the server, run the complete tomorrow-slate query, and verify no fixture is missing.

## Verification Commands

```bash
npm test
python3 -m py_compile ml/train_challenger.py
npm run predict -- --sport basketball --season 2026/27 --date 2026-11-28
curl -fsS 'http://localhost:3000/api/slate?sport=basketball&season=2026%2F27&date=2026-11-28&limit=200'
```
