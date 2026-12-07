# Smooth Slate, Visual Polish, and Model Evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make the prediction experience lighter, smoother, and more trustworthy while improving the model feedback loop.

**Architecture:** Keep the existing Node/SQLite API and vanilla frontend boundaries. Add compact API projections for first render, lazy detail loading, and a small set of presentation helpers rather than expanding god files. Extend the existing feature snapshot and challenger pipeline with leakage-safe evaluation and role/opportunity features.

**Tech Stack:** Node.js 22, SQLite, vanilla browser modules, Motion 14, Python 3 challenger model, Node test runner.

## Global Constraints

- Preserve existing routes and URL state behavior.
- Keep full feature snapshots available through explicit detail/debug paths, not the initial table payload.
- Treat did-not-play as a separate outcome from zero production.
- Respect `prefers-reduced-motion` and keyboard access.
- Run `npm test`, `npm run architecture:check`, and `npm run performance:smoke` before completion.

### Task 1: Compact prediction and slate responses

**Files:**
- Modify: `server/prediction-queries.js`
- Modify: `server/index.js`
- Modify: `public/app/prediction-panels.js`
- Test: `test/predictions.test.js`, `test/performance-smoke.test.js`

- [x] Add compact list mapping that excludes `featureSnapshot`, recent-game arrays, and repeated availability source metadata.
- [x] Add a detail query by prediction/game that returns the full explanation payload.
- [x] Make slate return compact forecasts initially and a lazy detail route for expanded game rows.
- [x] Add tests for compact response shape and detail response shape.
- [x] Run focused prediction and performance tests.

### Task 2: Smooth loading and table interactions

**Files:**
- Modify: `public/app/prediction-panels.js`
- Modify: `public/app/runtime.js`
- Modify: `public/styles/components.css`
- Modify: `public/styles/app.css`
- Test: `test/predictions.test.js`

- [x] Add skeleton rows and retry states for slate and predictions.
- [x] Add compact/comfortable table density state without changing URL semantics.
- [x] Add progressive row-detail loading and preserve expanded state through refreshes.
- [x] Add sticky filter/table controls and table-surface-only horizontal scrolling on small screens.
- [x] Add Motion transitions for chart updates, row changes, menus, and status chips with reduced-motion fallback.
- [x] Add accessibility assertions for expanded state and keyboard focus.

### Task 3: Model evaluation and learning loop

**Files:**
- Modify: `server/prediction-health.js`
- Modify: `server/prediction-learning.js`
- Modify: `public/app/prediction-panels.js`
- Modify: `ml/train_challenger.py`
- Test: `test/prediction-health.test.js`, `test/prediction-learning.test.js`, `test/prediction-training.test.js`

- [x] Expose current-run settlement status separately from historical training readiness.
- [x] Add paired rolling evaluation by stat, role, availability, and confidence band.
- [x] Add calibration and interval-coverage summaries to the health response.
- [x] Add feature contribution labels for recent form, prior-season weight, matchup, minutes, and availability.
- [x] Add model promotion gates that require minimum improvement without calibration regression.
- [x] Add a UI scorecard showing what performed, what missed, and why.

### Task 4: Opportunity features and DNP separation

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `ml/train_challenger.py`
- Modify: `server/prediction-training.js`
- Test: `test/prediction-training.test.js`, `test/prediction-learning.test.js`

- [x] Add rest/back-to-back, home/away, recent starter/bench rate, expected minutes trend, and teammate availability features when source data exists.
- [x] Keep explicit played/DNP outcomes separate and never score DNP as zero production.
- [x] Keep missing-source features null/unknown rather than fabricating values.
- [x] Add leakage-safe feature and cutoff tests.

### Task 5: Verification and release audit

**Files:**
- Modify: `scripts/performance-smoke.js`
- Test: all existing tests and smoke checks

- [x] Tighten slate decoded budget after compact projection lands.
- [x] Run the full test suite.
- [x] Run architecture and performance checks.
- [x] Verify desktop/tablet/phone behavior and reduced motion.
- [x] Document any remaining data-source limitations in the roadmap.

## Recorded data-source limitations

- Basketball prediction context is based on the canonical NBA 2026/27 rows currently in the database. API-NBA remains an optional live source; ESPN is the fallback when the key is absent or unavailable.
- Team attack/defence ranks are season-to-date points-for and points-against proxies, not possession-adjusted ratings.
- Availability and injury evidence is timestamped, but it can lag provider updates; unknown values stay unknown and reduce evidence confidence rather than being fabricated.
- Challenger promotion remains gated by settled, played outcomes. Did-not-play rows are retained for audit and excluded from production-stat error metrics.
- Football coverage continues to depend on the imported historical provider releases and their competition-specific depth; no new football provider calls were introduced by this slate/model pass.
