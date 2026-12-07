# Prior-Season Prediction Features Implementation Plan

> **For agentic workers:** Execute this plan task-by-task with tests at each boundary. The active rolling-form model remains the champion until the historical challenger passes the existing promotion gates.

**Goal:** Re-import raw NBA 2025/26 player-game logs and use them as a leakage-safe, decaying prior for current-season forecasts and Python challenger features.

**Architecture:** Keep historical data in `historical_datasets` and canonical game rows separate from the active 2026/27 read model. A focused prior-reader module will aggregate the prior season by normalized player name and team name, then `prediction-generation.js` will blend per-minute rates only when the current-season sample is small. The exported feature snapshot will expose the prior block to the Python challenger, which will be evaluated on the existing time-based holdout and never auto-promoted.

**Tech Stack:** Node 24 `node:sqlite`, existing hoopR importer, SQLite historical snapshots, Python 3 standard-library ridge challenger, Node test runner.

## Global Constraints

- Preserve the current 2026/27 champion and prediction API shape.
- Historical data must be available before the prediction cutoff and must not use future 2026/27 outcomes.
- DNP rows remain excluded from error metrics and training targets.
- Prior-season weight is at most 0.35 and decays to zero after six current-season games.
- Do not synthesize historical games when the source snapshot has no raw matches.
- Run the full test suite before reporting completion.

---

### Task 1: Restore raw 2025/26 hoopR game logs

**Files:**
- Modify: `data/app.db` through the existing importer only
- Verify: `server/providers/hoopr.js`, `server/backfill-nba-canonical.js`

**Interfaces:**
- Consumes: public hoopR release `player_game_logs_2026.csv`.
- Produces: the existing `historical_datasets` row for `hoopR-nba-stats`, season `2025/26`, with a `matches` array.

- [ ] **Step 1: Import the completed 2025/26 season.**

Run:

```sh
npm run import-hoopr -- 2026 all
```

Expected: a successful `hoopR-nba-stats` import for season `2025/26`.

- [ ] **Step 2: Verify raw matches before canonical backfill.**

Run:

```sh
sqlite3 -header -column data/app.db "SELECT season, json_array_length(data, '$.matches') AS matches FROM historical_datasets WHERE source='hoopR-nba-stats' AND season='2025/26';"
```

Expected: `matches` is greater than zero.

- [ ] **Step 3: Backfill only the restored season.**

Run:

```sh
npm run backfill-nba-canonical -- --dataset-id 7
```

Expected: the run succeeds and creates/updates only canonical `2025/26` games and lines; the source snapshot remains queryable.

---

### Task 2: Build the historical prior reader

**Files:**
- Create: `server/prediction-history.js`
- Create: `test/prediction-history.test.js`

**Interfaces:**
- Consumes: `historical_datasets.data.matches`, `dataset.teams`, and current canonical player/team names.
- Produces: `loadHistoricalPriors(db, {season, source}) -> {season, source, players}` where `players` maps normalized player name to `{playerName, teamNames, games, minutesPerGame, rates, byOpponent}`.

- [ ] **Step 1: Write the failing reader test.**

The test inserts one historical snapshot with two games for one player, reads it through `loadHistoricalPriors`, and asserts minutes/game plus points, rebounds, assists, and threes per minute are derived from the box-score counts.

- [ ] **Step 2: Run the focused test and confirm it fails because the module is absent.**

Run:

```sh
node --test test/prediction-history.test.js
```

- [ ] **Step 3: Implement the pure aggregation.**

Use exact normalized names for matching, derive points as `2 * (fgm - tpm) + 3 * tpm + ftm` when provider points are absent, ignore zero-minute lines, and keep opponent aggregates separate. Return an empty map when the snapshot has no raw matches.

- [ ] **Step 4: Run the focused test and confirm it passes.**

Run:

```sh
node --test test/prediction-history.test.js
```

---

### Task 3: Blend the prior into the transparent forecast

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `test/predictions.test.js`

**Interfaces:**
- Consumes: `loadHistoricalPriors` and current-season recent lines.
- Produces: `featureSnapshot.historicalPrior` and forecasts whose prior weight is `min(0.35, max(0, (6 - recentGames) / 6 * 0.35))`.

- [ ] **Step 1: Add a failing forecast test.**

Add historical prior data to the fixture, generate forecasts with one current-season game, and assert the snapshot contains the prior season and a positive prior weight. Generate again with six current-season games and assert the prior weight is zero.

- [ ] **Step 2: Run the focused prediction tests and confirm the new test fails.**

Run:

```sh
node --test test/predictions.test.js --test-name-pattern='historical prior'
```

- [ ] **Step 3: Implement the minimal blend.**

Load the prior map once per prediction run, match by normalized player name with a team-name compatibility bonus, blend minutes/game and per-minute production rates, and preserve current-season opponent history as the stronger signal whenever it exists. Store the prior season, source, match status, games, rates, and weight in the immutable feature snapshot.

- [ ] **Step 4: Run prediction tests and verify the blend.**

Run:

```sh
node --test test/predictions.test.js
```

---

### Task 4: Expose prior features to the Python challenger

**Files:**
- Modify: `ml/train_challenger.py`
- Modify: `test/ml-challenger.test.js`
- Modify: `server/prediction-generation.js`

**Interfaces:**
- Consumes: `featureSnapshot.historicalPrior` from settled exports.
- Produces: challenger feature names for prior games, prior weight, minutes/game, and four per-minute rates; model version `0.2`.

- [ ] **Step 1: Add a failing challenger fixture assertion.**

Include a historical prior block in the fixture row and assert the generated report lists `historical_prior_weight` and `historical_points_per_minute` among its model features.

- [ ] **Step 2: Run the focused Python challenger test and confirm it fails.**

Run:

```sh
node --test test/ml-challenger.test.js
```

- [ ] **Step 3: Add the numeric prior features to `feature_vector`.**

Missing prior fields must map to zero so existing exports remain readable. Increment the challenger version to `0.2` and keep the same time-based holdout and promotion checks.

- [ ] **Step 4: Run the focused challenger tests and confirm they pass.**

Run:

```sh
node --test test/ml-challenger.test.js
```

---

### Task 5: Retrain, compare, and verify

**Files:**
- Modify: `README.md` with the historical-prior behavior and commands
- Verify: `data/exports/prediction-training-2026-27.jsonl`, `data/models/challenger-2026-27.json`

**Interfaces:**
- Consumes: newly settled current-season predictions and historical prior snapshots.
- Produces: an auditable challenger report; the active champion changes only if the existing promotion gates pass.

- [ ] **Step 1: Generate a fresh current-season forecast.**

Run:

```sh
npm run predict -- --sport basketball --season 2026/27 --horizon 2
```

- [ ] **Step 2: Run the full test suite.**

Run:

```sh
npm test
```

Expected: all tests pass, including prior-feature, duplicate-roster, training-gate, and API tests.

- [ ] **Step 3: Verify the new run has no duplicate player-game rows and the prior block is present.**

Use the prediction API and a bounded SQLite query; do not expose internal IDs in user-facing UI copy.

- [ ] **Step 4: Report the baseline/challenger comparison.**

If the challenger loses any required metric, retain rolling-form v2 and report the failed gate. If it passes, keep the promotion decision explicit for review rather than silently changing the champion.

