# Prediction Market and Evaluation Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the NBA prediction pipeline market-aware, availability-safe, and measurable enough to learn from every settled forecast without confusing player, team, and game markets.

**Architecture:** Add an explicit market scope to the existing immutable market-line store, preserve the current rolling-form model as champion, and attach conservative recommendation guards to generated forecasts. Extend evaluation with model-comparison summaries and keep market performance keyed by scope so player props do not get mixed with team or game totals.

**Tech Stack:** Node.js, built-in `node:test`, SQLite migrations, existing server-side prediction modules, and the current browser prediction panels.

## Global Constraints

- Keep existing imported rows readable and backfill their scope without changing historical odds.
- Preserve point-in-time cutoffs: no post-cutoff market or availability evidence may enter a forecast.
- Do not promote the challenger automatically; model promotion remains evidence-based.
- Recommendations must never be emitted for an explicitly out player.
- Run the focused tests first, then the full test suite before reporting completion.

---

### Task 1: Make market scope explicit and repair game/team snapshots

**Files:**
- Create: `server/migrations/016-market-scopes.sql`
- Modify: `server/market-lines.js`
- Modify: `server/providers/stake-sportsbook.js`
- Test: `test/market-lines.test.js`
- Test: `test/market-import.test.js`

**Interfaces:**
- `importMarketLines()` accepts or infers `scope` (`player`, `team`, or `game`).
- `listMarketLines()` exposes `scope` and can filter by it.
- `gameMarketSnapshot()` returns moneyline plus pre-cutoff game total data.
- Stake normalization sets scope from the resolved entity rather than relying on `selection = 'match'` alone.

- [x] Write failing tests for scope persistence, legacy-row backfill, and game-total snapshot selection.
- [x] Run `node --test test/market-lines.test.js test/market-import.test.js` and verify the new assertions fail.
- [x] Add the additive migration, scope inference, scope filtering, and game-total snapshot support.
- [x] Run the focused tests until they pass, then run the existing market tests again to verify compatibility.

### Task 2: Gate recommendations by availability and evidence quality

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `public/app/prediction-panels.js`
- Test: `test/predictions.test.js`

**Interfaces:**
- Forecast snapshots include `recommendationGuard` with `allowed`, `reason`, and `playProbability`.
- Explicitly out players return forecasts for analysis but have an empty `recommendedMarkets` list.
- Questionable players remain visible, but their recommendation state records the evidence threshold that was applied.

- [x] Write failing generation tests for an out player and a low-play-probability player.
- [x] Run the focused prediction test and confirm the guard is missing or recommendations are still emitted.
- [x] Add a small pure guard helper and apply it after market selection, without deleting the forecast itself.
- [x] Render the guard reason beside the market recommendations so the UI distinguishes “no edge” from “not eligible”.
- [x] Run the focused prediction tests and the existing same-game/multi tests.

### Task 3: Add model comparison and scope-aware market scorecards

**Files:**
- Modify: `server/prediction-evaluation.js`
- Modify: `server/index.js`
- Modify: `public/app/prediction-panels.js`
- Test: `test/prediction-evaluation.test.js`
- Test: `test/api.test.js`

**Interfaces:**
- `comparePredictionModels(db, options)` returns one compact metric summary per model name/version.
- The evaluation response exposes `modelComparison` for season scope.
- Market performance keys include their scope where available and remain backward-compatible for existing player snapshots.

- [x] Write failing unit/API tests for model comparison and scope labels.
- [x] Run the focused evaluation/API tests to verify the new fields are absent.
- [x] Implement the comparison using the same deduplication and point-in-time filters as the primary evaluation.
- [x] Add a compact UI readout for champion versus challenger metrics and market-family hit rates.
- [x] Run focused tests and check the response shape against the existing UI consumers.

### Task 4: Repair weak personal-foul confidence and document the learning loop

**Files:**
- Modify: `server/prediction-generation.js`
- Modify: `server/prediction-health.js`
- Modify: `README.md`
- Test: `test/prediction-health.test.js`
- Test: `test/predictions.test.js`

**Interfaces:**
- Personal-foul forecasts use a minimum-sample confidence flag and wider uncertainty when recent foul observations are sparse.
- Health reports identify sparse personal-foul evidence separately from broad model failure.
- README documents the champion/challenger loop, market scorecard, and the safe role of sportsbook odds as a baseline rather than ground truth.

- [x] Write failing tests for sparse personal-foul evidence and the health reason.
- [x] Run the focused health/prediction tests to verify the current narrow interval behavior.
- [x] Add the minimum-sample calibration rule and expose its reason in the snapshot/health output.
- [x] Update the README with the operational workflow and run the focused tests again.

### Task 5: Full verification

**Files:**
- No new production files.

- [x] Run `npm test`.
- [x] Run the prediction-health and market-import smoke checks against an in-memory database.
- [x] Inspect the final diff and confirm no API token, sportsbook credential, or generated database backup was added.

