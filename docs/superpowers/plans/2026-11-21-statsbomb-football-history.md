# StatsBomb Football Historical Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import a real StatsBomb Open Data football competition into the app's isolated history store, starting with FIFA World Cup 2018.

**Architecture:** Add a pure StatsBomb adapter that combines match metadata, lineups, and event JSON into the existing normalized historical input contract. Add a bounded-concurrency downloader and CLI for public raw GitHub files, then import through `importHistoricalDataset`; no API-Football requests or live football rows are changed. StatsBomb fields that are not present or cannot be derived reliably remain `null`.

**Tech Stack:** Node.js >=22.13, built-in `fetch`, `node:test`, existing aggregation/history modules, no new npm dependencies.

## Global Constraints

- Use StatsBomb Open Data only for the selected open competition/season; do not add credentials or call the paid StatsBomb service.
- The first real import is competition `43`, season `3` (FIFA World Cup 2018), using raw JSON files under `data/matches`, `data/lineups`, and `data/events`.
- State the required StatsBomb attribution in docs: credit StatsBomb and use their logo when publishing derived analysis.
- Preserve missingness: `sob`, `xaT`, and non-goalkeeper `sotf`/`sv` remain `null` because the open event payload does not provide those directly.
- Derive only auditable counts: passes/completions/key passes, shots/on-target/goals/xG, assists, tackles, interceptions, aerial duels, fouls, offsides, cards, and goalkeeper shots faced/saves.
- The import is isolated in `historical_datasets`; do not delete or replace the live API-Football 2024/25 table.

---

### Task 1: Add parser fixtures and failing tests

**Files:**
- Create: `test/fixtures/statsbomb-mini.json`
- Create: `test/statsbomb.test.js`

**Fixture:** Include one two-team match, two lineup entries with position intervals, one goalkeeper card, and representative events for a pass (complete/incomplete), shot (goal and saved), pass shot assist, tackle duel, aerial duel, interception, foul, offside, and goalkeeper shot saved.

**Interface under test:**

```js
parseStatsBombDataset({competitionId, seasonId, matches, lineupsByMatch, eventsByMatch})
  -> {sport:'football', source:'statsbomb-open-data', competition, season, teams, matches, ages, finishedMatches}
```

- [ ] **Step 1:** Write tests for team/match grouping, minutes from lineup intervals, position mapping (`Goalkeeper -> GK`, back/midfield/forward roles), and the event count mappings.
- [ ] **Step 2:** Assert missing `sob`, `xaT`, and outfield `sotf`/`sv` are `null`, while goalkeeper `sotf`/`sv` count only the corresponding goalkeeper events.
- [ ] **Step 3:** Run `node --disable-warning=ExperimentalWarning --test test/statsbomb.test.js` and confirm it fails because the adapter is absent.

### Task 2: Implement the pure StatsBomb adapter

**Files:**
- Create: `server/providers/statsbomb.js`
- Test: `test/statsbomb.test.js`

**Interfaces:**

```js
parseStatsBombDataset(input) -> normalized history input
statsBombUrl(kind, competitionId, seasonId, matchId?) -> string
statsBombPosition(positionName) -> 'GK'|'DF'|'MF'|'FW'
```

- [ ] **Step 1:** Validate the required match/lineup/event structures and use stable IDs `sb-team-*`, `sb-player-*`, and `sb-match-*`.
- [ ] **Step 2:** Compute player minutes from lineup position intervals, using the event timeline to handle extra time; skip unused substitutes with no played interval.
- [ ] **Step 3:** Accumulate counts from events: `Pass` increments `pa` and completed passes increment `pcomp`; `shot_assist`/`goal_assist` increment `kp`/`a`; `Shot` increments `sh`, on-target outcomes increment `sot`, goals increment `g`, and `statsbomb_xg * 10` adds to `xgT`; `Duel`/`Interception`/`Foul Committed`/`Offside` map to their respective keys; lineup cards map to `yc`/`rc`; goalkeeper events map `Shot Faced`/`Shot Saved`.
- [ ] **Step 4:** Set `apps=1`, leave `xaT`/unavailable fields `null`, and return all known teams and usable matches with `finishedMatches` equal to the input match count.
- [ ] **Step 5:** Run the focused parser tests until green.

### Task 3: Add public download/import CLI

**Files:**
- Modify: `server/history.js`
- Create: `server/import-statsbomb.js`
- Modify: `package.json`
- Create: `test/statsbomb-import.test.js`

**Interfaces:**

```js
fetchStatsBombDataset({competitionId, seasonId, fetchImpl = globalThis.fetch}) -> Promise<normalized input>
importStatsBombDataset(db, options) -> Promise<import result>
```

- [ ] **Step 1:** Write an injected-fetch test verifying the matches URL and one lineup/event URL, then assert import leaves `countPlayers(db,'football')` unchanged.
- [ ] **Step 2:** Implement bounded-concurrency JSON fetching with concise HTTP errors and no raw payload logging; resolve competition/season labels from the match metadata.
- [ ] **Step 3:** Add `npm run import-statsbomb -- 43 3`, accepting optional `competitionLabel` only when needed for a custom fixture, and print only provenance/counts.
- [ ] **Step 4:** Run focused tests and the full suite.

### Task 4: Import World Cup 2018 and document it

**Files:**
- Modify: `README.md`
- Review: `server/providers/statsbomb.js`, `server/import-statsbomb.js`

- [ ] **Step 1:** Document `npm run import-statsbomb -- 43 3`, the StatsBomb attribution requirement, and the fields intentionally left missing.
- [ ] **Step 2:** Stop the server, run the real import, restart it, and verify `/api/history` contains the football snapshot while `/api/status` still reports API-Football 2024/25.
- [ ] **Step 3:** Run `npm test` and report imported match/player counts plus the next available competition choice.
