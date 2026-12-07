# Prediction Quality Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make predictions easier to trust and improve by measuring market-level performance, exposing complete fixture coverage, and selecting only time-valid positive-edge markets.

**Architecture:** Keep the existing rolling-form forecaster as the champion. Add small, pure helpers around its existing market snapshots and slate read model so the model remains reproducible while evaluation and recommendation logic become explicit. All new behavior is settled-status aware and point-in-time safe.

**Tech Stack:** Node.js 22, SQLite, Node's built-in test runner, existing browser read model.

## Global Constraints

- Do not count live, scheduled, missing, or did-not-play outcomes as played wins or losses.
- Do not use market lines captured after the forecast cutoff.
- Do not silently omit Match Center fixtures from slate coverage reporting.
- Keep existing public prediction fields backward compatible.

---

### Task 1: Add market-level performance evaluation

**Files:**
- Modify: `server/prediction-evaluation.js`
- Test: `test/prediction-evaluation.test.js`

**Interfaces:**
- Produces `marketPerformanceForPredictions(rows)` and an `evaluatePredictions(...).marketPerformance` object keyed by market name.
- Each market result contains `predictions`, `settled`, `played`, `wins`, `losses`, `hitRate`, `averageEdge`, and `averageExpectedValue` for over/under selections.

- [x] **Step 1: Write failing tests** for over/under wins, pending rows, did-not-play rows, stale lines, and market aggregation.
- [x] **Step 2: Run `node --test test/prediction-evaluation.test.js` and verify the new assertions fail because `marketPerformanceForPredictions` is missing.
- [x] **Step 3: Implement a pure evaluator that reads `snapshot.markets`, settles only played actuals, and preserves separate over/under results.
- [x] **Step 4: Add `marketPerformance` to both the empty and populated evaluation responses.
- [x] **Step 5: Re-run the focused test, then the complete test suite.

### Task 2: Make positive-edge market recommendations explicit

**Files:**
- Modify: `server/market-lines.js`
- Modify: `server/prediction-generation.js`
- Test: `test/market-lines.test.js`

**Interfaces:**
- Produces `selectMarketRecommendations(markets, options)` with `minEdge`, `minExpectedValue`, `minProbability`, and `allowStale` controls.
- Forecast rows expose `recommendedMarkets` while retaining the existing `markets` snapshot.

- [x] **Step 1: Write failing tests** proving stale lines and negative-edge sides are excluded, while a positive-edge over/under is retained with its market, side, line, odds, edge, and expected value.
- [x] **Step 2: Run the focused market tests and verify the new assertions fail.
- [x] **Step 3: Implement deterministic recommendation filtering and sorting by edge, then attach recommendations to each forecast feature snapshot and output.
- [x] **Step 4: Re-run focused tests and the complete suite.

### Task 3: Report complete Match Center coverage

**Files:**
- Modify: `server/prediction-queries.js`
- Test: `test/prediction-schedule.test.js` or a new `test/prediction-slate-coverage.test.js`

**Interfaces:**
- `listDailySlate(...).totals` adds `fixtures`, `gamesWithForecasts`, `gamesWithoutForecasts`, and `coverage`.
- Each slate game adds `predictionAvailable` and `coverageReason` (`forecasted`, `no-eligible-player-history`, or `excluded-status`).

- [x] **Step 1: Write failing coverage tests with one fixture that has forecasts and one fixture that does not.
- [x] **Step 2: Run the focused test and verify the new totals/fields fail.
- [x] **Step 3: Implement coverage accounting without removing fixture-only games from the slate.
- [x] **Step 4: Re-run focused tests and the complete suite.

### Task 4: Follow-up model work

**Files:**
- Modify after Tasks 1–3 are green: `server/prediction-generation.js`, `server/team-prediction.js`, `ml/train_challenger.py`, and related tests.

**Scope:** Use the new market-performance report to calibrate edge thresholds by market family, add freshness-aware availability penalties, and train/evaluate separate market-family challengers. This is intentionally gated on the audit data from Tasks 1–3 rather than hard-coding thresholds from one day's results.

- [x] Add a 36-hour availability freshness decay and version the champion model as rolling-form v5.
- [x] Add league-anchor-v2 team scoring calibration, home-court adjustment, and role-weighted availability impact.
- [x] Add a quality gate for API same-game multi recommendations.
- [x] Add player-stat, player-count, and player-combo market-family performance reporting.
- [ ] Calibrate family-specific thresholds after enough settled market observations accumulate.
- [ ] Train and evaluate separate market-family challengers behind the existing promotion gate.

