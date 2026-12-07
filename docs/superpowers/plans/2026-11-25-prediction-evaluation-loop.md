# Prediction Evaluation Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a measurable prediction-performance loop that settles completed forecasts, reports error and confidence calibration, and gives the future Python/ML model a trustworthy outcome history.

**Architecture:** Keep the current Node.js rolling-form model as the baseline. Reuse the existing immutable `player_predictions` rows and `actual_json` settlement fields, compute evaluation metrics from stored predictions on demand, expose them through a dedicated API endpoint, and render them in the Predictions view. No Python dependency is introduced until enough settled outcomes exist to train and compare a challenger model.

**Tech Stack:** Node.js 22 built-in SQLite, inline browser UI, Node test runner, existing HTTP server.

> **Implementation status (2026-11-25):** The evaluation loop, daily learning handoff, versioned export, prediction-history audit UI, and regression coverage are implemented. The stabilization follow-up also adds latest-forecast deduplication, atomic/fail-closed exports, explicit pending-error handling, responsive Compare tables, accessible percentile labels, and a no-content favicon route. The current live NBA import is ESPN-backed because the configured API-NBA free plan does not expose 2026/27.

## Global Constraints

- Basketball predictions remain the only supported prediction sport.
- Metrics must never rewrite forecast features or estimates.
- Missing actuals are excluded from error metrics and reported as coverage gaps.
- Confidence remains an evidence score, not a betting probability.
- Use existing database migrations and test fixtures; do not add a Python runtime dependency in this milestone.
- Use TDD: each behavior gets a failing test before production code.

---

### Task 1: Define evaluation metrics and test fixtures

**Files:**
- Modify: `test/predictions.test.js`
- Create: `test/prediction-evaluation.test.js` only if the existing fixture cannot stay readable

**Interfaces:**
- Consumes: `generatePredictions`, `settlePredictions`, existing prediction fixture.
- Produces: executable expectations for `evaluatePredictions(db, options)`.

- [ ] **Step 1: Write the failing test**

Add a fixture that generates two predictions, marks one scheduled game final, inserts a player line, settles it, and asserts:

```js
const evaluation = evaluatePredictions(db, {sport: 'basketball', season: '2026/27'});
assert.equal(evaluation.totals.predictions, 4);
assert.equal(evaluation.totals.settled, 1);
assert.equal(evaluation.metrics.points.count, 1);
assert.equal(evaluation.metrics.points.mae, expectedAbsoluteError);
assert.equal(evaluation.metrics.points.rmse, expectedRootMeanSquareError);
assert.equal(evaluation.metrics.points.bias, expectedSignedError);
assert.ok(evaluation.metrics.points.intervalCoverage >= 0 && evaluation.metrics.points.intervalCoverage <= 1);
assert.ok(evaluation.calibration.some(row => row.predictions > 0));
```

Also assert that an unsettled row is not included in error metrics and that a confidence band reports its settled count.

- [ ] **Step 2: Run the focused test**

Run: `node --test test/predictions.test.js test/prediction-evaluation.test.js`

Expected: FAIL because `evaluatePredictions` is not exported.

- [ ] **Step 3: Keep the test fixture deterministic**

Use explicit estimates and actuals in the existing in-memory fixture so the test checks the metric calculation rather than the forecast model.

---

### Task 2: Implement server-side evaluation

**Files:**
- Modify: `server/predictions.js`
- Modify: `test/predictions.test.js` exports/imports as needed

**Interfaces:**
- Consumes: `player_predictions`, `prediction_runs`, `games`, JSON forecast/actual payloads.
- Produces: `evaluatePredictions(db, {sport, season, runId = null})`.

- [ ] **Step 1: Add metric helpers**

Implement small pure helpers for numeric values:

``js
metricSummary(rows, key) // {count, mae, rmse, bias, intervalCoverage}
confidenceBand(value)     // '<50%', '50–59%', '60–69%', '70–79%', '80%+'
```

For each settled prediction, compare `production[key].estimate` with `actual[key]`; for interval coverage, check `lower <= actual <= upper`. Round output consistently with the existing `round` helper.

- [ ] **Step 2: Implement `evaluatePredictions`**

Select the requested run (latest for the sport/season when `runId` is omitted), load all rows for that run, parse forecasts and actuals, and return:

```js
{
  run: mapRun(runRow),
  totals: {predictions, settled, unsettled, coverage},
  metrics: {
    minutes: metricSummary(...),
    points: metricSummary(...),
    rebounds: metricSummary(...),
    assists: metricSummary(...),
    threes: metricSummary(...),
    pra: metricSummary(...)
  },
  calibration: [
    {band, minConfidence, maxConfidence, predictions, settled, coverage, mae, rmse}
  ],
  byPlayer: [{playerId, playerName, predictions, settled, pointsMae, praMae}]
}
```

Exclude rows with missing actual values from that stat’s metric count. Return `run: null` and empty structures when no run exists.

- [ ] **Step 3: Export the function**

Add `evaluatePredictions` to the module exports.

- [ ] **Step 4: Run focused tests**

Run: `node --test test/predictions.test.js test/prediction-evaluation.test.js`

Expected: PASS.

---

### Task 3: Expose evaluation through HTTP

**Files:**
- Modify: `server/index.js`
- Modify: `test/api.test.js`

**Interfaces:**
- Consumes: `evaluatePredictions`.
- Produces: `GET /api/predictions/evaluation?sport=basketball&season=YYYY/YY&runId=...`.

- [ ] **Step 1: Add failing route assertions**

Assert a successful response contains `totals`, `metrics.points`, and `calibration`. Assert invalid sport, season, limit-style run ID, and unknown run ID produce the same class of validation responses as `/api/predictions`.

- [ ] **Step 2: Run the route test**

Run: `node --test test/api.test.js`

Expected: FAIL because the route does not exist.

- [ ] **Step 3: Implement the route**

Import `evaluatePredictions`, validate sport/season/runId, select the current database season when omitted, and return JSON.

- [ ] **Step 4: Run route tests**

Run: `node --test test/api.test.js`

Expected: PASS.

---

### Task 4: Add a performance panel to the Predictions view

**Files:**
- Modify: `public/index.html`
- Modify: `test/api.test.js` static page contract assertions

**Interfaces:**
- Consumes: `/api/predictions/evaluation`.
- Produces: a visible performance summary above the forecast table.

- [ ] **Step 1: Add the failing page contract test**

Assert the page contains `predictionEvaluation`, `loadPredictionEvaluation`, `Prediction performance`, `MAE`, and `confidence calibration`.

- [ ] **Step 2: Run the page test**

Run: `node --test test/api.test.js`

Expected: FAIL because the view has no evaluation panel.

- [ ] **Step 3: Implement the UI**

Add prediction evaluation state, abort/token handling, and a loader called whenever the Predictions tab is opened. Render:

- forecast count, settled count, and coverage;
- PTS/PRA MAE and interval coverage;
- confidence-band rows showing forecast count, settled count, and MAE;
- a clear “No settled outcomes yet” state instead of fake accuracy.

Keep the panel independent from table filters so it describes the complete selected run.

- [ ] **Step 4: Run page tests**

Run: `node --test test/api.test.js`

Expected: PASS.

---

### Task 5: Make the daily runner report learning progress

**Files:**
- Modify: `server/run-predictions.js`
- Modify: `test/predictions.test.js` or create `test/run-predictions.test.js`

**Interfaces:**
- Consumes: `settlePredictions`, `generatePredictions`, `evaluatePredictions`.
- Produces: JSON CLI output with `settled` and compact evaluation totals.

- [ ] **Step 1: Add a failing runner assertion**

Assert the runner output includes `evaluation.totals.predictions`, `evaluation.totals.settled`, and `evaluation.totals.coverage` after settlement and regeneration.

- [ ] **Step 2: Implement the output**

Run evaluation after the new prediction run is generated and add only the compact totals/PTS/PRA metrics to stdout. Do not print raw feature rows or credentials.

- [ ] **Step 3: Run the runner test**

Run: `node --test test/run-predictions.test.js`

Expected: PASS.

---

### Task 6: Full verification and Python/ML handoff

**Files:**
- Modify: `docs/superpowers/plans/2026-11-25-prediction-evaluation-loop.md` only for completion notes

### Completion notes

- Prediction actuals now include every modeled stat (minutes, PTS, REB, AST, 3PM, PRA) and explicit played/DNP state.
- ESPN summary rows marked `didNotPlay` are retained as canonical game lines instead of being silently dropped.
- ESPN injury snapshots are imported by the daily NBA runner and exposed at `/api/injuries`.
- The Predictions view now includes a stat-by-stat scorecard with “what worked” and “what missed” readouts.
- The training export keeps one latest pre-tip forecast per player/game/model, writes atomically, and refuses to erase a non-empty export when a read unexpectedly returns zero rows.
- Prediction history now shows forecast and cutoff timestamps, while pending rows leave errors blank instead of displaying misleading zeroes.
- The daily CLI learning runner now passes its database handle correctly; the audited 2026/27 import completed with ESPN fallback, 93 injury rows, 134 settled training rows, and zero unresolved identities.
- The full regression suite passes (260 tests); the live server responds on port 3000 and the ML validator reports all six modeled stats present.

- [x] **Step 1: Run all tests**

Run: `npm test`

Expected: all tests pass.

- [x] **Step 2: Verify the live app**

Open localhost:3000, open Basketball → Predictions, confirm the performance panel shows either settled metrics or the explicit no-outcomes state, and confirm forecasts still render.

- [x] **Step 3: Define the Python/ML trigger**

Move Python/ML into the next milestone after at least 50–100 settled player-game outcomes per common stat and a stable export contract. Start with a Python challenger model that reads a versioned training dataset exported from `player_predictions`, compares itself against rolling-form on a time-based holdout, and is only promoted when it beats the baseline without worse calibration.

- [x] **Step 4: Keep the model boundary configurable**

The Node runner should eventually select `rolling-form` or a Python model adapter by configuration; this milestone only creates the evaluation evidence required for that decision.

