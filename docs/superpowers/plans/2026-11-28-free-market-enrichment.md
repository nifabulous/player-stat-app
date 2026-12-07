# Free Market Enrichment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a no-paid-data path that imports free NBA moneyline/team-market snapshots and exposes them as time-safe features for model calibration and challenger training.

**Architecture:** Keep ESPN public schedule, injury, and box-score data as the primary source. Add a small adapter for Stake's documented read-only Sportsbook API, using its free unauthenticated catalogue/matches path and normalizing team selections into the existing `market_lines` table. Keep The Odds API as an optional moneyline-only fallback for users who already have a free key. Attach the latest pre-cutoff game-market snapshot to each player forecast. The rolling champion remains unchanged; the local challenger can evaluate the new market features without leaking post-cutoff data.

**Tech Stack:** Node.js 22, built-in `fetch`, SQLite migrations already used by the app, existing `market_lines` importer, Python-standard-library challenger.

## Global Constraints

- Use only free tools and free-tier markets; do not add paid-only APIs or player-prop endpoints.
- Never place bets or scrape Stake or call private browser endpoints; imported lines remain research/calibration data.
- Stay within Stake's documented no-key limit of four requests per hour. Do not paginate or fetch per-match props by default without an explicit API key and a deliberate request budget.
- Never include API keys in URLs, logs, persisted payloads, or summaries.
- Respect the existing cutoff rule: only captured lines at or before the forecast cutoff are eligible.
- Preserve the current champion model and existing prediction ledger semantics.
- Keep new source files under the 650-line architecture budget.

---

### Task 1: Normalize free market snapshots

**Files:**
- Create: `server/providers/stake-sportsbook.js`
- Create: `server/providers/odds-api.js`
- Create: `test/odds-api.test.js`
- Create: `test/stake-sportsbook.test.js`

**Interfaces:**
- Consumes: Stake's documented `/sports`, `/tournaments`, and `/matches` responses plus canonical SQLite games/teams. The Odds API adapter remains a small h2h-only fallback.
- Produces: Stake catalogue fetching and normalization helpers plus `fetchOddsApiSnapshot(...)` and `normalizeOddsApiEvents(...)`, returning normalized `market_lines` rows plus skipped-event counts.

- [x] **Step 1: Write the failing tests** for American/decimal conversion, canonical team-name matching within a bounded start-time window, deterministic first-book moneyline extraction, and rejection of missing/invalid keys.
- [x] **Step 2: Run `node --test test/odds-api.test.js`** and verify the new tests fail because the adapter does not exist.
- [x] **Step 3: Implement both adapters** with HTTPS-only URL validation, Stake keys sent only in `X-API-Key`, no secret-bearing errors, and one `moneyline` row per team selection using decimal odds. Parse paired Stake over/under selections when their public match payload supplies a line.
- [x] **Step 4: Run the focused tests** and verify all pass.

### Task 2: Add free-only import commands

**Files:**
- Create: `server/import-stake.js`
- Create: `server/import-odds-api.js`
- Modify: `package.json`
- Modify: `.env.example`
- Test: `test/odds-api.test.js`

**Interfaces:**
- Consumes: `PSL_STAKE_API_KEY` (optional), `PSL_STAKE_API_BASE_URL`, `PSL_DB`, and the Stake adapter. The fallback command consumes `PSL_ODDS_API_KEY`.
- Produces: `npm run import-stake -- --season 2026/27`, importing public Stake match markets into `market_lines`; `npm run import-odds-api -- --season 2026/27` remains moneyline-only.

- [x] **Step 1: Add failing CLI parser tests** for the default HTTPS endpoint, season validation, required key, and refusal of `spreads`, `totals`, or player markets in free mode.
- [x] **Step 2: Run the focused parser tests** and verify they fail.
- [x] **Step 3: Implement both CLIs** with bounded request counts, stable JSON summaries, safe errors, and `importMarketLines` persistence. The Stake command uses at most three catalogue/matches requests without a key.
- [x] **Step 4: Add the package script and environment documentation.**
- [x] **Step 5: Run adapter and CLI tests** and verify all pass.

### Task 3: Expose pre-cutoff game-market features

**Files:**
- Modify: `server/market-lines.js`
- Modify: `server/prediction-generation.js`
- Modify: `ml/train_challenger.py`
- Test: `test/market-lines.test.js`
- Test: `test/predictions.test.js`
- Test: `test/ml-challenger.test.js`

**Interfaces:**
- Consumes: imported `moneyline` team rows and the forecast cutoff.
- Produces: `gameMarkets` in each immutable feature snapshot with home/away odds, fair probabilities, capture time, and stale protection; challenger feature names prefixed `game_market_`.

- [x] **Step 1: Write failing tests** proving post-cutoff lines are excluded, home/away selections map correctly, and Python feature extraction includes only numeric pre-cutoff game-market values.
- [x] **Step 2: Run the focused tests** and verify they fail.
- [x] **Step 3: Implement `gameMarketSnapshot`** in `market-lines.js`, call it from `buildForecast`, and add corresponding Python feature extraction.
- [x] **Step 4: Run the focused Node and Python tests** and verify all pass.

### Task 4: Document the free stack and verify the app

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/plans/2026-11-28-free-market-enrichment.md`

- [x] **Step 1: Document free-source boundaries:** ESPN public feed, Stake's no-key read-only match import, optional free Odds API moneyline-only import, local challenger, and why NBA.com `nba_api` remains an optional/manual fallback because of throttling.
- [x] **Step 2: Run `npm test`, `npm run architecture:check`, and syntax checks.**
- [x] **Step 3: Verify the running server still serves `/api/markets`, `/api/predictions`, and `/api/status`.**
- [x] **Step 4: Report exact free-tier limitations and the one user action required: set `PSL_STAKE_API_KEY` only if the public 4-request/hour limit is not enough.
