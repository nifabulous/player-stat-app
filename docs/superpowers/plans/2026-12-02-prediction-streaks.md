# Prediction Streaks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Predictions → Streaks view that surfaces repeatable NBA player and team stat thresholds, shows the sample and hit rate behind each row, compares the selected slate’s model and Stake line when reliable, and leaves the existing forecast/recommendation model behavior unchanged.

**Architecture:** Build a server-side read model from the canonical games, player_game_lines, canonical_players, canonical_teams, player_predictions, prediction_runs, and market_lines tables. Expose it through a validated, cached API endpoint. Add a client-side tab that requests the read model, renders player/team scopes and metric/mode filters, and links into existing player/team detail views. Keep the canonical threshold layer separate from bookmaker-line comparison so stable streak evidence is not silently changed by line movement or missing Stake history.

**Tech Stack:** Node.js 22, built-in node:test, SQLite access already used by the app, vanilla browser modules in public/app, existing prediction/market helpers, and the current CSS token system.

## Global Constraints

- Use the approved design spec at docs/superpowers/specs/2026-12-02-prediction-streaks-design.md as the behavioral source of truth.
- Do not change recommendedMarkets, forecast means, confidence scores, prediction generation, bet placement, or any other betting side effect in version one.
- Do not infer a team’s total from player streak rows. Team rows must use reliable team-game aggregates and must show an explicit unavailable state for unsupported metrics.
- Count only completed games before the selected slate cutoff. For players, require played = 1 and minutes > 0; a positive-minute zero-stat game is a valid miss.
- Use up to the latest 20 eligible games per entity and require at least five eligible games before a row can qualify.
- A Stake-line hit rate is shown only when at least five historical snapshots exist for the same entity/metric and the exact historical line can be evaluated. Otherwise show “insufficient line history” or “unavailable,” never a guessed rate. The selected slate’s current line is a separate latest-snapshot lookup and is not suppressed merely because it was captured after the historical cutoff.
- Keep all date/cutoff calculations in the project’s configured local timezone; do not compare local dates by slicing arbitrary UTC timestamps.
- Reuse existing prediction-panels.js, runtime.js, view-state, image helpers, CSS tokens, and player/team navigation patterns rather than adding a new frontend framework or dependency.
- Follow the git workflow in `AGENTS.md` for branches and commits. Record verification checkpoints in the plan and test output too.

---

## Task 1: Implement the canonical streak read model (TDD)

**Files:**

- Create server/prediction-streaks.js.
- Create test/prediction-streaks.test.js.
- Read and reuse helpers from server/research-queries.js, server/prediction-queries.js, server/market-lines.js, and server/prediction-schedule.js; do not duplicate schema migrations.
- No database migration is expected; the implementation uses the existing canonical game-line, prediction, logo, and market-line columns.

### Step 1: Write failing unit tests for metric definitions and eligibility

- [ ] Add an in-memory fixture with canonical NBA teams/players, final games in the requested season, and player_game_lines rows containing points, minutes, played, and counts_json.
- [ ] Assert the canonical metric map and thresholds are exact:

~~~js
points: 10,
rebounds: 5,
assists: 4,
threes: 2,
turnovers: 2,
blocks: 1,
pointsRebounds: 15,
pra: 20,
assistsRebounds: 8,
stealsBlocks: 1.5,
firstQuarterPoints: 4,
personalFouls: 2,
~~~

- [ ] Add a DNP row (played = 0, minutes = 0) and an inactive row with a positive-looking stat payload; assert neither is eligible.
- [ ] Add a positive-minute zero-stat row; assert it counts as an eligible miss.
- [ ] Add more than 20 eligible games; assert only the latest 20 are used.
- [ ] Add fewer than five eligible games; assert no qualified row is returned.
- [ ] Add a game after the requested cutoff; assert it is excluded even when it is marked final.
- [ ] Add a postponed/cancelled game and assert it contributes neither a sample nor a hit.

Run the focused test and confirm it fails because the read-model module does not exist yet:

~~~bash
node --test test/prediction-streaks.test.js
~~~

### Step 2: Add the read-model constants and pure metric helpers

- [ ] Export STREAK_METRICS, STREAK_MODES, and STREAK_WINDOW = 20 from server/prediction-streaks.js.
- [ ] Make STREAK_METRICS a configuration-driven immutable map containing the threshold, display label, source count keys, and whether player/team scope is supported; keep the API keys stable even when labels change.
- [ ] Implement metricValue(line, metric) using the existing prediction metric keys (points, rebounds, assists, threes, turnovers, blocks, pointsRebounds, pra, assistsRebounds, stealsBlocks, firstQuarterPoints, personalFouls), sourcing reb, ast, stl, blk, tov, pf, q1pts, and tpm from counts_json and points from the column.
- [ ] Return null for missing source counts rather than coercing missing data to zero.
- [ ] Treat a positive-minute row with a missing value for the selected metric as incomplete evidence: exclude it from that metric’s hit/sample denominator and add a data-quality caution. A reported zero remains an eligible miss.
- [ ] Define a canonical hit as metricValue >= the configured threshold, including the 1.5 steals-plus-blocks threshold.
- [ ] Implement qualifiesByMode(hits, sample, mode):
  - perfect: hits === sample and sample >= 5.
  - strong: hits / sample >= 0.8 and sample >= 5.
  - all: the same minimum sample, with rows sorted by rate, sample, and recency.
- [ ] Keep threshold and hit-rate calculations as pure functions so tests can cover them without a database.

### Step 3: Implement player streak aggregation

- [ ] Export listPredictionStreaks(db, options) with this stable input/output contract:

~~~js
listPredictionStreaks(db, {
  sport = 'basketball',
  league = 'NBA',
  season,
  date,
  cutoffAt,
  scope = 'player',
  metric = 'points',
  mode = 'strong',
  playerId,
  teamId,
  limit = 200,
})
// => {
//   asOf, sport, league, season, date, cutoffAt, scope, mode,
//   metric, threshold, rows, totals, availableDates, marketFreshness
// }
~~~

- [ ] Query only NBA final games from the requested season at or before cutoffAt, joining player lines to canonical_players, canonical_teams, and game dates.
- [ ] Filter player rows to played = 1 and minutes > 0, compute the selected metric, discard null metric values from that metric’s denominator, order the remaining rows newest-first, and retain 20 rows while counting omitted nulls in dataQuality.
- [ ] Compute hits, sample, hitRate, lastGameDate, lastValue, and a compact recentValues array for each row.
- [ ] Include playerId, playerName, teamId, teamName, teamAbbreviation, and existing logo/photo URLs when available.
- [ ] Include availability and dataQuality fields so a missing or questionable source is visible in the UI rather than hidden.

### Step 4: Implement team aggregation without player-row approximation

- [ ] Group eligible player box-score rows by team_id and game_id for final games before the cutoff.
- [ ] Sum source counts only from positive-minute, played player rows. Exclude a team-game from the sample when no eligible player row exists.
- [ ] Derive team points, rebounds, assists, threes, turnovers, blocks, personal fouls, and supported combinations from the aggregate. Do not derive team Q1 points unless a reliable team-level Q1 source exists.
- [ ] For team points, compare the summed eligible player points with the canonical game score; mark a mismatch as partial/incomplete and exclude it from the qualified denominator. For other team metrics, require every contributing player row to contain the required source count and mark the game partial when a required count is missing.
- [ ] Return supported: false, availability: unavailable, and a reason for unsupported metrics rather than emitting a fabricated streak.
- [ ] Include teamId, teamName, teamAbbreviation, logo URL, hits, sample, hitRate, lastGameDate, and recentValues for supported team rows.

### Step 5: Add the Stake-line comparison layer

- [ ] Find the canonical selected-slate game for each player/team row by local date and entity identity, then read the latest Stake market_lines rows for that game and metric, preserving every alternate line, paired over/under odds, captured time, and source. Expose currentLines plus a primary currentLine chosen with the existing market-comparison ordering; a row with no selected-slate game has no current line.
- [ ] Filter market enrichment to provider stake-sportsbook. If listMarketLines needs a provider filter, extend that helper and its tests rather than mixing another sportsbook into the Stake comparison.
- [ ] Join market rows by canonical player/team/game identity and the metric mapping, applying existing aliases only before the canonical ID is stored.
- [ ] Query historical Stake snapshots by canonical entity/metric/game identity, require captured_at <= that historical game’s scheduled_at to prevent leakage, and evaluate a historical hit only when the snapshot line and completed-game stat are both present. Match history to the primary current line, while retaining alternate current lines for display rather than silently collapsing them.
- [ ] Keep separate over and under exact-line results (lineOverHitRate, lineUnderHitRate, lineSample, and linePushes); a strict over clears when value > line, a strict under clears when value < line, and an exact push is excluded from both rates. The UI may display the side matching the current market context without changing the canonical streak.
- [ ] Require five distinct historical game snapshots (one latest pre-game snapshot per game) before returning lineHitRate, lineHits, and lineSample; for the canonical over-threshold board these fields alias the over-side result, while lineUnderHitRate remains available separately. Otherwise return lineHistoryStatus: insufficient.
- [ ] Mark a missing current line as currentLineStatus: unavailable. Reuse the existing market-row cutoff semantics with the selected game’s scheduled_at to mark a post-start capture stale; do not invent a second age threshold in version one. Never substitute the canonical threshold for a missing Stake line.
- [ ] Keep line comparison separate from canonical hitRate; the row must still be useful when no Stake history exists.

### Step 6: Join model evidence without mutating model output

- [ ] Join player rows to the selected slate’s latest player_predictions run and extract the metric estimate/confidence from its production/probabilities JSON using the same camelCase metric keys. For team rows, use an existing team projection for the matched selected-slate game only when projectTeamMarkets can provide it; otherwise return modelEstimate/modelConfidence as null instead of deriving a team model from streak rows.
- [ ] Return modelEstimate, modelConfidence, and the prediction identifier as display-only evidence.
- [ ] Do not write predictions, recalculate forecasts, alter recommendation gates, or apply streak results as model features in this version.
- [ ] Add a replay assertion that the raw prediction payload before and after streak computation is byte-for-byte equivalent for the same fixture.

### Step 7: Add mode, filter, sorting, and empty-state behavior

- [ ] Validate scope (player or team), metric from STREAK_METRICS, mode (perfect, strong, or all), season, date, and limit (1–500).
- [ ] Treat date as optional at the HTTP boundary: when omitted, select the earliest available NBA slate date from the same local-date helper used by /api/slate; when supplied, require a valid YYYY-MM-DD calendar date.
- [ ] Apply the mode filter server-side, then sort by hitRate DESC, sample DESC, and lastGameDate DESC; for perfect, retain only 100% rows.
- [ ] Return deterministic empty results with rows: [], totals, and availableDates so the UI can render a deliberate empty state.
- [ ] Ensure a player/team filter returns either the matching row or an empty result, never a broad unfiltered fallback.

### Step 8: Run the focused backend tests

- [ ] Run node --test test/prediction-streaks.test.js.
- [ ] Confirm tests cover thresholds, rolling windows, DNP/minutes, zero-stat games, missing counts, cutoff handling, derived metrics, team support, and all three modes.

---

## Task 2: Add and test the cached streaks API

**Files:**

- Modify server/index.js.
- Update the existing imports from server/predictions.js and server/market-lines.js to expose the streak service and any provider-filtered market helper it needs.
- Modify server/market-lines.js to add an optional provider filter while preserving the existing listMarketLines contract.
- Extend test/market-lines.test.js when that helper changes, proving alternate lines and existing callers remain unchanged.
- Create test/prediction-streaks-api.test.js using the repository’s existing API test harness conventions.

### Step 1: Write failing route-contract tests

- [ ] Assert GET /api/predictions/streaks?sport=basketball&season=2026%2F27&date=YYYY-MM-DD&scope=player&metric=points&mode=perfect returns 200 with the read-model envelope.
- [ ] Assert invalid scope, metric, mode, season, date, and out-of-range limit return 400 with a stable error shape.
- [ ] Assert team scope returns explicit unsupported-metric metadata rather than a 500.
- [ ] Assert stale/missing current lines, over/under exact-line fields, push handling, and insufficient line history are represented in JSON.
- [ ] Assert repeated requests hit the existing memoByDbVersion cache and include the same data contract.

### Step 2: Add the route before the generic prediction routes

- [ ] Add a dedicated /api/predictions/streaks branch before /api/predictions so it cannot be swallowed by a generic handler.
- [ ] Parse query parameters with the project’s existing validation helpers.
- [ ] Derive cutoffAt from the selected local slate date using the existing prediction-schedule timezone utilities. Keep explicit cutoffAt injection inside the read-model unit tests; do not expose it as a public query parameter.
- [ ] Call listPredictionStreaks through memoByDbVersion with a cache key containing sport, season, date/cutoff, scope, metric, mode, entity filter, limit, and the latest Stake capture timestamp for the selected slate.
- [ ] Return JSON with Cache-Control consistent with other read-only prediction endpoints and no side effects.
- [ ] Include asOf, selected date/cutoff, and market freshness in the response and cache key so a late market import invalidates the affected result.

### Step 3: Verify the API in isolation

- [ ] Run node --test test/prediction-streaks-api.test.js.
- [ ] Run the existing prediction/read-cache tests to prove no existing endpoint contract changed.

---

## Task 3: Add the Predictions → Streaks UI and filters

**Files:**

- Modify public/index.html.
- Modify public/app/core.js.
- Modify public/app/prediction-core.js.
- Modify public/app/prediction-panels.js.
- Modify public/app/runtime.js.
- Modify public/view-state.js.
- Modify public/styles/components.css.
- Create test/prediction-streaks-ui.test.js using Node’s existing file/string assertion style for frontend contract checks.

### Step 1: Add failing UI contract assertions

- [ ] Assert the Predictions navigation includes a streaks section and a matching panel id.
- [ ] Assert the accessible labels expose Players/Teams, mode, metric, and date controls.
- [ ] Assert the empty, loading, error, unavailable-line, stale-line, and unsupported-team copy is present in the rendered markup.
- [ ] Assert no rendered streak control has a bet placement or bankroll action.

### Step 2: Add tab state and URL persistence

- [ ] Add streaks to the prediction section id list in public/view-state.js.
- [ ] Add predictionStreaks state in public/app/core.js with data, loading, error, scope, metric, and mode, plus request sequencing/abort handling that matches existing prediction loaders.
- [ ] Persist the selected section and streak filters in the URL using stable parameters such as psec=streaks, stscope=player|team, stmetric=points, and stmode=strong; keep sdate as the shared selected slate date.
- [ ] Restore those values on page load, normalize invalid values to the safe defaults (player, points, strong), and preserve existing prediction URL behavior.
- [ ] Update pickDate in public/app/prediction-core.js so selecting a date while Streaks is active reloads streak data.

### Step 3: Add the panel shell and loader

- [ ] Add a Streaks button to the existing prediction section navigation and a panel with a stable id/data attribute in public/index.html.
- [ ] Add loadPredictionStreaks({ force = false } = {}) in public/app/prediction-panels.js.
- [ ] Build the request URL from the selected slate date, scope, metric, mode, and current season; use the existing JSON fetch/error/request-token conventions.
- [ ] Make renderPredictionSections() show the Streaks panel exactly like the existing Today, Forecasts, Accuracy, and Health panels.
- [ ] Trigger a streak request when the section is selected, when its date/filter changes, and when retry is clicked; avoid duplicate requests while one is in flight.

### Step 4: Render the evidence-first streak cards

- [ ] Add a compact intro explaining: “Canonical thresholds show repeatable production; Stake line status is separate and may be unavailable.”
- [ ] Add a date strip using the existing dateStrip helper and controls for Players/Teams, metric, and mode.
- [ ] Add summary tiles for qualified rows, perfect rows, market-aligned rows, and caution flags; show average canonical hit rate and rows with usable Stake-line history as secondary evidence rather than replacing those four design tiles.
- [ ] Define market-aligned as a fresh current Stake line plus a finite model estimate that is on the same over side as the canonical streak (modelEstimate > current line); define caution flags as stale/unavailable lines, insufficient line history, unsupported metrics, incomplete source counts, or model disagreement. This is display evidence only, not a recommendation gate.
- [ ] Render each row with:
  - entity logo/photo and name;
  - metric label and canonical threshold;
  - hits/sample and canonical hit rate;
  - last five eligible values;
  - model estimate/confidence when available;
  - current Stake line/odds when fresh;
  - exact-line history status/rate when at least five snapshots exist;
  - explicit badges for “line unavailable,” “line stale,” “insufficient line history,” and “unsupported team metric.”
- [ ] Link player rows to the existing player view and team rows to the existing team view without creating new navigation semantics.
- [ ] Include match-context navigation when the existing row payload contains a canonical game link; never create a wager action from a streak row.
- [ ] Keep sorting server-driven and display the server-provided sample/rate values verbatim.
- [ ] Render deliberate loading skeletons, retryable errors, no-qualified-rows, no-data-for-date, and unsupported-scope states.

### Step 5: Wire runtime event delegation

- [ ] Update public/app/runtime.js to load/render Streaks on section selection and route data-streak-scope, data-streak-metric, data-streak-mode, retry, and date-picker events.
- [ ] Ensure keyboard activation works for every filter and row link; do not rely on pointer-only handlers.
- [ ] Cancel or ignore stale responses when the user changes date/scope/metric/mode quickly.

### Step 6: Add responsive styling

- [ ] Append namespaced .streak-* styles to public/styles/components.css using existing colors, borders, radii, typography, and focus tokens.
- [ ] Keep desktop rows scannable as a two-column evidence layout and collapse to stacked cards on mobile.
- [ ] Preserve readable odds/status text at the current mobile breakpoint and add visible focus states.
- [ ] Avoid introducing a new image asset dependency; use existing team logos/player photos with graceful fallbacks.

### Step 7: Run frontend-focused tests

- [ ] Run node --test test/prediction-streaks-ui.test.js.
- [ ] Run the existing prediction/view-state/UI-copy tests and fix any regressions before browser QA.

---

## Task 4: Document the contract and verify end to end

**Files:**

- Modify README.md in the prediction/market documentation area, adding the endpoint/behavior note there.

### Step 1: Document user-visible behavior

- [ ] Explain the Streaks tab, Players/Teams toggle, canonical thresholds, rolling 20-game window, five-game minimum, and supported metrics.
- [ ] Explain that Stake lines are comparison evidence only, with exact-line history requiring five snapshots and explicit stale/unavailable states.
- [ ] State that version one does not feed streaks back into forecast generation or recommendation selection.
- [ ] Include one example API request and the meaning of hitRate, lineHitRate, modelEstimate, and status fields.

### Step 2: Run the complete automated suite

- [ ] Run npm test.
- [ ] Run npm run architecture:check.
- [ ] Re-run the read-cache and prediction replay tests and confirm the raw forecast payload, recommendation fields, and settled ledger rows are unchanged.
- [ ] Record the test commands and results in the handoff; do not claim completion from a focused test alone.

### Step 3: Perform browser QA

- [ ] Start the app using the project’s normal development command.
- [ ] Open Predictions → Streaks and verify the default player/points/strong view.
- [ ] Change date, scope, metric, and mode; refresh and verify URL restoration.
- [ ] Verify player links, team links, logos, model evidence, fresh/stale/missing Stake-line states, and unsupported team-metric states.
- [ ] Verify loading/error/empty states and keyboard navigation.
- [ ] Check the narrow/mobile layout and confirm rows remain readable without horizontal clipping.
- [ ] Confirm the existing Today, Forecasts, Accuracy, and Health panels still load normally.

### Step 4: Final self-review

- [ ] Compare every requirement in docs/superpowers/specs/2026-12-02-prediction-streaks-design.md against an implemented task or test.
- [ ] Search the plan and implementation for unresolved placeholders (TODO, TBD, FIXME, “later”) and resolve each one or remove it.
- [ ] Confirm field names, metric keys, query parameters, and status values match across server, API, client state, UI, and tests.
- [ ] Confirm no new code places a bet, changes an existing recommendation, or silently treats missing market data as a hit.

---

## Execution Notes

- Work task-by-task in the order above; each task should be green before moving to the next.
- Use the existing test fixtures and helper conventions rather than adding a second database setup path.
- Keep the first implementation read-only and replayable. A future iteration can evaluate streak features as a challenger model only after this UI/read model has outcome and calibration evidence.
- Commit each task, following the git workflow in `AGENTS.md`. Keep the focused test checkpoints and the final full-suite output as implementation evidence.

