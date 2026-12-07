# hoopR NBA Historical Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import one real NBA season from the public hoopR/SportsDataverse player-game-log CSV into the app's isolated historical dataset store.

**Architecture:** Add a source-specific adapter that parses the documented `player_game_logs_{season}.csv` release asset, groups player rows into games, maps NBA box-score columns to the app's basketball count keys, and delegates storage to `importHistoricalDataset`. Add a no-auth HTTP fetch path and a CLI, while keeping `/api/dataset` and the current API-NBA live tables unchanged. The adapter stores only aggregated history, never the downloaded raw CSV.

**Tech Stack:** Node.js >=22.13, built-in `fetch`, `node:test`, existing `server/history.js` importer, no new npm dependencies.

## Global Constraints

- Use the public, versioned SportsDataverse CSV release for `nba_stats_player_game_logs`; do not add an API key or scrape NBA endpoints from this app.
- The source URL is `https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nba_stats_player_game_logs/player_game_logs_{endingYear}.csv`.
- hoopR uses starting-year seasons, while release asset names use the ending year; the CLI argument `2025` means NBA 2024/25 and is stored with provenance season `2024/25`.
- Only rows with positive minutes become player lines; DNP/zero-minute rows are excluded from player aggregates.
- Missing numeric source fields become `null`, not zero; the existing `sumCounts` behavior must preserve missingness.
- The CSV adapter uses `SF` as an explicit fallback position because the player-game-log release has no position column; documentation must call this out.
- History imports remain separate from the current live `teams`, `players`, `player_splits`, and `/api/dataset` data.
- Do not persist raw CSV, provider credentials, or unbounded source payloads in SQLite.

---

### Task 1: Add a hoopR CSV fixture and parser contract tests

**Files:**
- Create: `test/fixtures/hoopr-player-game-logs.csv`
- Create: `test/hoopr.test.js`

**Fixture:** Include the exact lower-case release headers used by the public asset (`season_id,player_id,player_name,team_id,team_abbreviation,team_name,game_id,game_date,matchup,wl,min,fgm,fga,fg_pct,fg3m,fg3a,fg3_pct,ftm,fta,ft_pct,oreb,dreb,reb,ast,stl,blk,tov,pf,pts,plus_minus,fantasy_pts,video_available,season,season_type`) and five rows: two teams in one regular-season game, one zero-minute DNP row, and two teams in one playoff game. Include a quoted player name to prove CSV quoting works.

**Interface under test:**

```js
parseHoopRCsv(csv, {endingYear: '2025', seasonType: 'all'})
  -> {sport: 'basketball', source: 'hoopR-nba-stats', competition: 'NBA', season: '2024/25', teams, matches, ages, finishedMatches}
```

- [ ] **Step 1: Write failing tests** for grouping two team rows into one match, count mapping (`FGA -> fga`, `FG3M -> tpm`, `REB -> reb`), positive-minute filtering, quoted names, playoffs filtering, and invalid/missing required headers.
- [ ] **Step 2: Run `node --disable-warning=ExperimentalWarning --test test/hoopr.test.js`** and confirm it fails because the adapter module does not exist.
- [ ] **Step 3: Review the expected normalized object** and ensure the fixture's `season=2025` is translated to `season='2024/25'` while the stored source remains `hoopR-nba-stats`.

### Task 2: Implement the pure hoopR CSV adapter

**Files:**
- Create: `server/providers/hoopr.js`
- Test: `test/hoopr.test.js`

**Interfaces:**

```js
parseHoopRCsv(csv, {endingYear, seasonType = 'all'} = {}) -> normalized history input
hoopRSeasonUrl(endingYear) -> string
parseHoopRMinutes(raw) -> integer minutes
```

- [ ] **Step 1: Implement a small CSV state machine** that handles commas, double quotes, escaped double quotes, CRLF, and the final row without requiring a package.
- [ ] **Step 2: Validate required headers** and throw `HistoryImportError`-style errors mentioning the missing header; accept additional source columns without storing them.
- [ ] **Step 3: Parse rows** with `parseHoopRMinutes`, finite numeric conversion, and `null` for blank numeric cells. Filter by `seasonType` (`all`, `regular`, or `playoffs`), reject rows for another `season`, and skip rows with zero minutes.
- [ ] **Step 4: Group rows by `game_id`**; build stable ids `hoopr-team-${team_id}` and `hoopr-player-${player_id}`, collect exactly two unique teams per game, and create `lines` with `pos: 'SF'`, `rating: null`, and the 13 basketball count keys.
- [ ] **Step 5: Return `finishedMatches` equal to grouped matches and run the focused tests until green.**

### Task 3: Add fetch, import, and CLI integration

**Files:**
- Modify: `server/history.js`
- Create: `server/import-hoopr.js`
- Modify: `package.json`
- Create: `test/hoopr-import.test.js`

**Interfaces:**

```js
fetchHoopRSeason({endingYear, seasonType = 'all', fetchImpl = globalThis.fetch})
  -> Promise<normalized history input>
importHoopRSeason(db, {endingYear, seasonType = 'all', fetchImpl, now?})
  -> Promise<{id, sport, source, competition, season, players, matches, coverage}>
```

- [ ] **Step 1: Add a failing injected-fetch test** that returns the fixture CSV, verifies the exact release URL, and verifies `importHoopRSeason` writes one isolated history dataset without changing live player counts.
- [ ] **Step 2: Implement `fetchHoopRSeason`** with `fetch`, a concise error for non-2xx responses, and no raw-body logging; pass the body to `parseHoopRCsv`.
- [ ] **Step 3: Implement `importHoopRSeason`** by calling `importHistoricalDataset` with source `hoopR-nba-stats`, competition `NBA`, and the adapter output; preserve exact provenance replacement semantics.
- [ ] **Step 4: Add `npm run import-hoopr -- 2025 [regular|playoffs|all]`**. Load `.env`, use `PSL_DB` or `data/app.db`, print only URL-free provenance/count summary, and set a non-zero exit code for bad arguments, network failures, or parser errors.
- [ ] **Step 5: Run focused tests and then `npm test`.**

### Task 4: Document and run the real 2024/25 import

**Files:**
- Modify: `README.md`
- Review: `server/providers/hoopr.js`, `server/import-hoopr.js`

- [ ] **Step 1: Document the public release source, the ending-year convention, the CLI command, the `SF` fallback position, and attribution/licensing responsibility.**
- [ ] **Step 2: Run `npm run import-hoopr -- 2025 all` against the existing `PSL_DB` and verify the live `/api/dataset?sport=basketball` response is unchanged while `/api/history` lists the imported 2024/25 snapshot.**
- [ ] **Step 3: Run `npm test` from a clean process and curl `/api/history`, `/api/status`, and `/api/dataset?sport=basketball`.**
- [ ] **Step 4: Report the imported counts and the next limitation: positions are not present in this release, so the adapter uses the documented fallback until a roster/position dataset is added.**
