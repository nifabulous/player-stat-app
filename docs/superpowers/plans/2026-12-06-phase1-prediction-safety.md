# Phase 1 Prediction Safety Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop stale, zero-heavy, and contradictory recommendations before expanding market coverage.

**Architecture:** Keep the existing champion forecasts and immutable market rows. Add pure safety helpers around NBA recommendation selection and football recommendation output, then extend the existing capture-window scheduler with a T-15 refresh checkpoint.

**Tech Stack:** Node.js 22, SQLite, existing Node test runner, existing market-capture and prediction modules.

## Global Constraints

- Forecasts remain available for research even when recommendations are blocked.
- No post-cutoff or stale market may produce a recommended NBA player prop.
- At most one mutually exclusive football result and one total side may be recommended per match.
- T-15 refreshes availability and predictions; T-24 and closing remain capture-only.
- Existing public contracts remain backward-compatible except for additive guard metadata and the new `t15` window.

---

### Task 1: Gate NBA recommendations by fresh markets and participation quality

**Files:**
- Modify: `server/prediction-generation.js`
- Test: `test/prediction-generation.test.js`
- Test: `test/predictions.test.js`

**Interfaces:**
- Add `recentParticipation(...)` and pure `zeroHeavyRecentLog(rows)` helpers.
- Extend `recommendationGuard(...)` with `marketCoverage` and `participationQuality` reasons.
- Add `participationQuality` to each feature snapshot.

- [x] Write failing tests for unavailable/stale markets, zero-heavy participation, and a clean active player.
- [x] Run the focused tests and verify recommendations are currently emitted or the new helper is missing.
- [x] Query the last five final player rows without filtering out DNPs, classify explicit non-played/zero-minute rows, and block only when at least two are present.
- [x] Compute market coverage before recommendation selection, require `available`, and preserve the forecast with an explicit guard reason.
- [x] Run the focused tests until green.

### Task 2: Make football recommendations mutually exclusive

**Files:**
- Modify: `server/football-predictions.js`
- Test: `test/football-predictions.test.js`

**Interfaces:**
- Add `selectExclusiveFootballRecommendations(recommendations, options)`.
- Preserve every comparison row while setting only one positive-edge result and one positive-edge total to `recommended`.
- Add `suppressedReason: 'mutually-exclusive'` to losing alternatives.

- [x] Write a failing test with positive-edge draw and away sides and assert only one result recommendation remains.
- [x] Run the focused football prediction test and verify it fails.
- [x] Implement deterministic selection by edge, probability, and selection order.
- [x] Run the focused football tests and confirm persisted forecasts use the constrained output.

### Task 3: Add the T-15 capture and refresh window

**Files:**
- Modify: `server/market-capture.js`
- Modify: `server/market-capture-cycle.js`
- Modify: `server/pregame-cycle.js`
- Test: `test/market-capture.test.js`
- Test: `test/market-capture-cycle.test.js`
- Test: `test/pregame-cycle.test.js`

**Interfaces:**
- `CAPTURE_WINDOWS.t15` has `offsetMinutes: 15` and `toleranceMinutes: 5`.
- `normalizeCaptureWindow` accepts `t15`, `15m`, and `t-15`.
- `runMarketCaptureCycle` runs T-15 with `captureOnly: false`.

- [x] Write failing window-classification and cycle-order tests for T-15.
- [x] Run the focused capture tests and verify the new assertions fail.
- [x] Add the window aliases, classification count, due-window ordering, and refresh behavior.
- [x] Run all capture and pregame tests until green.

### Task 4: Full verification and operational notes

**Files:**
- Modify: `README.md`
- Modify: `docs/market-integration.md`

- [x] Document the four checkpoints and the new recommendation-block reasons.
- [x] Run `npm test`.
- [x] Run `node --check server/prediction-generation.js server/football-predictions.js`.
- [x] Confirm no bookmaker action or stake-placement path was added.
