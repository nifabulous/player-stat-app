# Historical Source Import Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task.

**Goal:** Add a provenance-aware import path for normalized historical basketball or football snapshots without changing the active live dataset used by the dashboard.

**Architecture:** Keep the existing live tables and `/api/dataset` contract unchanged. Normalize historical match lines through the existing `buildLiveDataset` aggregation logic, then store the resulting snapshot as one JSON document in a separate `historical_datasets` table keyed by sport, source, competition, and season. Add a small importer module, a command-line entry point, and read-only history API routes. This phase does not download third-party files or embed provider credentials; it creates the stable boundary needed for StatsBomb, hoopR, or another licensed source adapter later.

**Tech Stack:** Node.js >=22.13, built-in `node:sqlite`, `node:test`, existing aggregate/dataset modules, no new npm dependencies.

## Global Constraints

- The current live `teams`, `players`, `player_splits`, `meta`, and `/api/dataset` behavior must remain unchanged.
- A history import must be isolated from live data and from other history snapshots; replacing one exact provenance key must not delete another.
- Every history snapshot requires `sport`, `source`, `competition`, and `season` provenance.
- Historical input uses count fields from `keysFor(sport)`; missing provider stats remain `null` through the existing aggregation semantics.
- API keys and raw provider responses must never be written to the history table, fixture files, or logs.
- Do not assume a source's license permits redistribution; the importer accepts already-licensed/normalized input and records its source for attribution.

---

### Task 1: Add an isolated historical snapshot table and database API

**Files:**
- Modify: `server/db.js`
- Create: `test/history-db.test.js`

**Interface:**

```js
replaceHistoricalDataset(db, {
  sport, source, competition, season, importedAt, data
}) -> {id, sport, source, competition, season, importedAt}
listHistoricalDatasets(db, sport?) -> [{id, sport, source, competition, season, importedAt, players, matches}]
readHistoricalDataset(db, id) -> {id, sport, source, competition, season, importedAt, data} | null
```

**Steps (TDD):**

1. Write a failing test that opens an in-memory DB, inserts a football snapshot, verifies it can be listed/read, replaces the same sport/source/competition/season key, and verifies a separate basketball key remains. Also verify `readSport` and `countPlayers` are unaffected.
2. Run `node --disable-warning=ExperimentalWarning --test test/history-db.test.js`; confirm it fails because the table/functions do not exist.
3. Add `historical_datasets` to `SCHEMA` with an integer primary key, required provenance columns, `data TEXT NOT NULL`, and a unique `(sport, source, competition, season)` constraint.
4. Implement the three functions using prepared statements and JSON serialization/deserialization. Derive list `players` and `matches` counts from the stored metadata envelope rather than parsing provider data in SQL.
5. Re-run the focused test, then the full test suite.

### Task 2: Build and validate a normalized historical importer

**Files:**
- Create: `server/history.js`
- Create: `test/history-import.test.js`
- Create: `test/fixtures/historical-football.json`

**Normalized input contract:**

```json
{
  "sport": "football",
  "source": "statsbomb-open-data",
  "competition": "Demo Competition",
  "season": "2019",
  "teams": [{"id": "t1", "name": "North"}, {"id": "t2", "name": "South"}],
  "matches": [{
    "id": "m1",
    "date": "2019-06-01",
    "teams": ["t1", "t2"],
    "lines": [{
      "playerId": "p1", "name": "Demo Player", "teamId": "t1", "pos": "M",
      "rating": 7.5,
      "counts": {"apps": 1, "min": 90, "sh": 1, "sot": 1, "sob": 0, "g": 1, "a": 0, "kp": 1, "pa": 20, "pcomp": 16, "tk": 1, "ic": 0, "awatt": 0, "awon": 0, "fo": 1, "off": 0, "yc": 0, "rc": 0, "xgT": 0, "xaT": 0, "sotf": 0, "sv": 0}
    }]
  }],
  "ages": {"p1": 24}
}
```

**Interface:**

```js
validateHistoricalInput(input) -> normalized input or throws HistoryImportError
importHistoricalDataset(db, input, {now?}) -> {id, sport, source, competition, season, players, matches, coverage}
```

**Steps (TDD):**

1. Add the fixture and failing tests for a valid import, duplicate provenance replacement, and rejection of missing provenance, unknown sports, malformed teams/matches, and count fields outside `keysFor(sport)`.
2. Run the focused importer test and confirm it fails.
3. Implement validation with actionable `HistoryImportError` messages; reject unknown count keys so a source adapter cannot silently lose data.
4. Call `buildLiveDataset` with the validated normalized records and `finishedMatches` defaulting to the number of supplied matches. Store an envelope containing `history` provenance plus the aggregated dataset, while keeping `source` and `season` in the aggregated dataset for compatibility.
5. Re-run the focused test and the full suite.

### Task 3: Add a usable import command

**Files:**
- Create: `server/import-history.js`
- Modify: `package.json`
- Modify: `README.md`

**Command:**

```sh
npm run import-history -- path/to/normalized-history.json
```

**Steps:**

1. Add the `import-history` script using the existing warning suppression convention.
2. Implement a small CLI that loads `.env`, resolves `PSL_DB` or `data/app.db`, reads one JSON file, calls `importHistoricalDataset`, and prints only the imported provenance and counts.
3. Return a non-zero exit code with a concise error for missing paths, invalid JSON, or validation failures; never print input secrets or the entire dataset.
4. Document the normalized contract, the command, source attribution/licensing responsibility, and the fact that history imports do not replace the dashboard's current live season.
5. Run the command against `test/fixtures/historical-football.json` in a temporary database and verify the result with the API test in Task 4.

### Task 4: Expose history through read-only API routes

**Files:**
- Modify: `server/index.js`
- Modify: `test/api.test.js`

**Routes:**

```text
GET /api/history
GET /api/history?sport=football
GET /api/history?id=1
```

**Steps (TDD):**

1. Add failing handler tests for empty history, sport filtering, reading a known snapshot, invalid sport, and unknown id.
2. Run the focused API test and confirm it fails.
3. Import the history fixture into the test DB, add the routes, and return metadata-only list entries. A detail response may return the aggregated snapshot but must not return API credentials or raw provider payloads.
4. Keep existing method/status behavior and `/api/dataset` response unchanged.
5. Run all tests and curl both routes against the running local server.

### Task 5: Final verification and handoff

**Files:**
- Review: `server/db.js`, `server/history.js`, `server/import-history.js`, `server/index.js`, `README.md`

**Steps:**

1. Run `npm test` from a clean process.
2. Run `npm run import-history -- test/fixtures/historical-football.json` with a temporary `PSL_DB`, then query `/api/history` and `/api/dataset?sport=basketball` to prove historical import and live data are independent.
3. Check that the dashboard still loads at `http://localhost:3000` and that `/api/status` still reports the live football and basketball providers/seasons.
4. Report the exact command and normalized shape needed for the next source adapter; do not claim StatsBomb or hoopR ingestion is complete until a source-specific adapter is added.
