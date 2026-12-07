# Split Jalen and Jaylin Williams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Separate two Oklahoma City players fused into one canonical record, restore the data the merge deleted, and stop any future merge or import from fusing two athletes again.

**Architecture:** Two code guards stop new fusions (merge refuses two athletes; name matching refuses a record that already holds another athlete from the same provider). A `player_predictions.excluded_reason` column takes forecasts built on fused inputs out of every metric without deleting them. A declarative repair (`data/repairs/*.json` + `server/repair-player-identity.js`) moves, restores and flags the exact rows, in one transaction, after a full backup, with a dry run by default.

**Tech Stack:** Node 24 (`node:sqlite`, `node:test`), SQLite (WAL), sqlite3 CLI for extraction.

## Global Constraints

- The forecast ledger never loses a row: rows are moved, restored or flagged, never deleted.
- Every write to the live database runs in one `BEGIN IMMEDIATE` transaction after `backupDatabase()`.
- The repair is idempotent: a second `--apply` reports `already-applied` and writes nothing.
- No step runs between 07:30 and 08:30 WAT (the scheduled daily import window).
- User-facing copy: no em or en dashes, no middle dots, no "unknown" text (saved preference).
- Every task follows TDD: failing test first, then the code.

## Governing invariant

> After the repair, every row tied to canonical player `230f0006-677d-4d58-926b-549d1adabe53` describes Jaylin Williams only, every row tied to `36e655a4-ab22-52e8-872c-4d4d3142a0b8` describes Jalen Williams only, and nothing about any other player, game, team or forecast changes. Derived tables (the `players`/`player_splits` read model) are regenerated, not edited.

## Evidence (verified 27 Nov 2026, read-only)

| Fact | Source |
|---|---|
| `230f0006` was created as **Jalen** Williams from `flashscore-player-4G5tbqUi` on 24 Nov | `data/backups/app.db-2026-11-25T08-29-24-744Z.db` |
| Jaylin was a separate record `10eb4ec5-38a6-4d0d-9467-ce9a973f912e` (`flashscore-player-jD1xaPEo`) | same backup |
| Between 25 Nov 08:29 and 26 Nov 06:33 the old automatic near-name merge folded Jaylin into `230f0006` and renamed it "Jaylin Williams" | `app.db-2026-11-26T06-33-06-622Z.db` |
| The merge kept Jalen's line and **deleted Jaylin's** in the 3 games both played: 21, 23, 26 Oct | `mergeCanonicalPlayer`, `server/identity-review.js:121` and `:124` |
| It also **deleted Jaylin's 4 forecasts** from the 24 Nov runs (kept Jalen's 4) | `server/identity-review.js:155`; backup rows |
| `230f0006` now holds both ESPN athletes (`4432823` Jaylin, `4593803` Jalen) and both Flashscore ids | `player_aliases` |
| All 38 `player_availability_evidence` rows on `230f0006` come from Jalen's ankle injury (ESPN athlete `4593803`) | `payload_json` |
| The 6 forecasts from the 26 Nov runs predict "Jaylin" as **out, 0 minutes** because of Jalen's injury | `player_predictions` |
| ESPN 22 Nov line on `230f0006` is Jaylin's DNP (low back spasms); neither appears on 24 or 26 Nov | ESPN summary API, events 401910030, 401910038, 401909320 |
| `36e655a4` is a roster-only Jalen record (Basketball-Reference alias `br:OKC:jalen-williams`, position SF) | `player_aliases`, `player_positions` |
| Jaylin's own ESPN injury rows (`4432823`) already point at `230f0006` | `player_injury_reports` |
| Latent crash: lines insert with a plain `INSERT` on `(game_id, player_id)`, so one box score listing both athletes fails the whole promotion | `server/promote-nba-batch.js:142-149` |

## Row map for the repair

| Table | Rows | Action |
|---|---|---|
| `player_aliases` | `espn-schedule/4593803`, `flashscore-web/flashscore-player-4G5tbqUi` (season 2026/27) | point at `36e655a4`, resolution `reviewed`, confidence 1 |
| `player_game_lines` | games `bb5220d2-cb71-4f92-91d6-408e1c4dc310` (21 Oct, 30 min 12 pts), `30da4c37-16e1-40c6-807d-281eec526f43` (23 Oct, 33 min 21 pts), `23dea0bd-87a9-41ed-8dec-3a2c3f80e6ea` (26 Oct, 32 min 8 pts) on `230f0006` | move to `36e655a4` (they are Jalen's) |
| `player_game_lines` | Jaylin's lines for the same 3 games (17/5, 15/3, 5/0) | restore under `230f0006` from the 25 Nov backup |
| `player_injury_reports` | 10 rows with `provider_player_id = '4593803'` | `canonical_player_id = 36e655a4` |
| `player_availability_evidence` | 38 rows on `230f0006` whose payload names athlete `/id/4593803/` | `player_id = 36e655a4` |
| `player_predictions` | `9bca7cc0-5b5a-4a9d-9d68-10dc82f7ab50`, `487d28e7-dd40-486c-9985-e883a4925459`, `2e516154-e1d1-4095-9479-3905dc2de866`, `765f2f10-0a56-405d-a2c9-0219782ab953` (Jalen, 24 Nov runs) | move to `36e655a4`, snapshot `playerId` corrected |
| `player_predictions` | `98ce2cc2-7752-4e63-a422-ea1b413ae6d6`, `871e5bfe-c403-46fe-a24d-71e064e334cb`, `11556518-873c-4330-81fe-73e725886af4`, `58d3ebf0-8392-4066-9668-6c68cea3a9ae` (Jaylin, 24 Nov runs, deleted by the merge) | restore under `230f0006` from the backup |
| `player_predictions` | `80d02990-0cc0-482b-b944-7bd59c00e6fb`, `63793920-b461-444f-b3eb-f72a6b9acdb6`, `a3671191-06eb-4ad0-b8bb-7741578da07e`, `b3cf3cb4-d133-4439-a0ef-077962f94fe1`, `8c2ffcc5-3fb1-4309-8f4c-e0175d1e06f7`, `63d74c80-632f-4c60-b24e-a5384865fad0` (26 Nov runs, fused inputs) | flag `excluded_reason`, keep under `230f0006` |
| `player_positions` | `230f0006` C (Jaylin), `36e655a4` SF (Jalen) | unchanged (already correct) |
| `canonical_players.display_name` | `230f0006` "Jaylin Williams", `36e655a4` "Jalen Williams" | unchanged |

No alias override file entry is needed: `resolvePlayer` looks up the alias row by provider id first (`server/identity.js:31-32`), so moved alias rows route every future import correctly.

---

### Task 1: Stop merges and name matches from fusing two athletes

**Files:**
- Modify: `server/identity-review.js:98-103` (`mergeCanonicalPlayer`)
- Modify: `server/identity.js:46-64` (`contextFor` and `compatible` inside `resolvePlayer`)
- Test: `test/identity-review.test.js`, `test/identity.test.js`

**Interfaces:**
- Produces: `mergeCanonicalPlayer(db, {sourceId, targetId, preferredName})` now may return `{merged: false, reason: 'distinct-provider-athletes' | 'shared-game'}`.

- [ ] **Step 1: Write the failing tests**

Append to `test/identity-review.test.js`:

```js
test('refuses to merge two records that hold different athletes from one provider', () => {
  const {mergeCanonicalPlayer} = require('../server/identity-review');
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('jalen', 'basketball', 'Jalen Williams', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('jaylin', 'basketball', 'Jaylin Williams', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', '4593803', '2026/27', 'jalen', 'Jalen Williams', 't1', 'name-team', 0.8, null);
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('espn-schedule', '4432823', '2026/27', 'jaylin', 'Jaylin Williams', 't1', 'name-team', 0.8, null);
  const result = mergeCanonicalPlayer(db, {sourceId: 'jaylin', targetId: 'jalen', preferredName: 'Jaylin Williams'});
  assert.deepEqual(result, {merged: false, reason: 'distinct-provider-athletes'});
  assert.equal(db.prepare('SELECT display_name FROM canonical_players WHERE id = ?').get('jalen').display_name, 'Jalen Williams');
  db.close();
});

test('refuses to merge two records that both have a line in the same game', () => {
  const {mergeCanonicalPlayer} = require('../server/identity-review');
  const db = setup();
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('other', 'basketball', 'New Playr', null, '2026-11-25T00:00:00.000Z');
  db.prepare('INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'other', 't1', 'flashscore-web', 0, null, 12, 4, '{}', null, null, '2026-11-25T09:00:00.000Z');
  assert.deepEqual(mergeCanonicalPlayer(db, {sourceId: 'other', targetId: 'p1'}), {merged: false, reason: 'shared-game'});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_game_lines WHERE game_id = ?').get('g1').n, 2, 'no line is deleted');
  db.close();
});
```

Append to `test/identity.test.js`:

```js
test('a same-name record that already holds another athlete from this provider is not a match', () => {
  const db = openDb(':memory:');
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct1', 'basketball', 'NBA', 'Home Team', 1);
  db.prepare('INSERT INTO canonical_teams VALUES (?, ?, ?, ?, ?)').run('ct2', 'basketball', 'NBA', 'Away Team', 1);
  db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)').run('cp-existing', 'basketball', 'Alex Smith', null, '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, selected_source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'basketball', 'NBA', '2026/27', '2026-11-24T00:00:00.000Z', 'final', 'ct1', 'ct2', 'fixture', '2026-11-24T00:00:00.000Z');
  db.prepare("INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run('g1', 'cp-existing', 'ct1', 'fixture', 1, null, 30, 20, '{}', null, null, '2026-11-24T00:00:00.000Z');
  db.prepare('INSERT INTO player_aliases VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('fixture', 'p1', '2026/27', 'cp-existing', 'Alex Smith', 'ct1', 'name-team', 0.8, null);
  const second = resolvePlayer(db, {provider: 'fixture', providerPlayerId: 'p9', season: '2026/27', providerName: 'Alex Smith', providerTeamId: 't1', canonicalTeamId: 'ct1', idFactory: () => 'cp-second'});
  assert.equal(second.resolution, 'unresolved');
  assert.equal(second.id, 'cp-second');
  db.close();
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/identity-review.test.js test/identity.test.js`
Expected: 3 failures. The merge tests report `merged: true`; the resolve test reports resolution `name-team` with id `cp-existing`.

- [ ] **Step 3: Add the merge guard**

In `server/identity-review.js`, directly after `if (!source || !target) return {merged: false};` (line 102):

```js
  // Two records that each hold a different athlete id from one provider in one season are two people,
  // and two records with lines in the same game are two people. Never fuse them (Jalen and Jaylin Williams).
  const distinctAthletes = db.prepare(`SELECT 1 AS found FROM player_aliases s
    JOIN player_aliases t ON t.provider = s.provider AND t.season = s.season AND t.provider_player_id <> s.provider_player_id
    WHERE s.canonical_player_id = ? AND t.canonical_player_id = ? LIMIT 1`).get(sourceId, targetId);
  if (distinctAthletes) return {merged: false, reason: 'distinct-provider-athletes'};
  const sharedGame = db.prepare(`SELECT 1 AS found FROM player_game_lines s
    JOIN player_game_lines t ON t.game_id = s.game_id
    WHERE s.player_id = ? AND t.player_id = ? LIMIT 1`).get(sourceId, targetId);
  if (sharedGame) return {merged: false, reason: 'shared-game'};
```

- [ ] **Step 4: Add the name-match guard**

In `server/identity.js`, inside `contextFor`, before its `return` (line 61), add:

```js
      // A different athlete id from this provider and season already lives on this record: not the same person.
      const otherAthlete = db.prepare(`SELECT 1 AS found FROM player_aliases
        WHERE canonical_player_id = ? AND provider = ? AND season = ? AND provider_player_id <> ? LIMIT 1`)
        .get(candidate.id, value.provider, value.season, value.providerPlayerId);
```

and change the `return` to:

```js
      return {hasSeasonContext: Boolean(seasonAlias || seasonLine), compatible: Boolean(compatibleAlias || compatibleLine) && !otherAthlete};
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/identity-review.test.js test/identity.test.js`
Expected: all pass, including the existing `merges provider suffix and initial-format variants only within the same team` (its records hold ids from different providers).

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: 0 failures.

---

### Task 2: Flag forecasts built on fused inputs, out of every metric

**Files:**
- Create: `server/migrations/008-prediction-exclusions.sql`
- Modify: `server/prediction-evaluation.js:199` and `:209` (both `WHERE pp.run_id IN (...)` clauses)
- Modify: `server/prediction-health.js:36` and `:46` (both `recentRows` WHERE clauses)
- Modify: `server/prediction-training.js:35` (`clauses`)
- Modify: `server/prediction-queries.js:400` (`listPlayerPredictionHistory` WHERE)
- Modify: `test/migrations.test.js` (migration count 7 to 8)
- Test: `test/prediction-exclusions.test.js`

**Interfaces:**
- Produces: column `player_predictions.excluded_reason TEXT` (NULL = counted). Task 3 writes it.

- [ ] **Step 1: Write the failing test**

Create `test/prediction-exclusions.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {generatePredictions, settlePredictions, evaluatePredictions, listPlayerPredictionHistory} = require('../server/predictions');
const {listPredictionTrainingRows} = require('../server/prediction-training');

function fixture(db) {
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('ex-home', 'basketball', 'NBA', 'Ex Home', 1), ('ex-away', 'basketball', 'NBA', 'Ex Away', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES ('ex-player', 'basketball', 'Ex Player', NULL, '2026-11-20T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('ex-final', 'basketball', 'NBA', '2026/27', '2026-11-20T10:00:00.000Z', 'final', 'ex-home', 'ex-away', 100, 90, 'fixture', '2026-11-20T12:00:00.000Z'),
      ('ex-next', 'basketball', 'NBA', '2026/27', '2026-11-25T10:00:00.000Z', 'scheduled', 'ex-home', 'ex-away', NULL, NULL, 'fixture', '2026-11-24T09:00:00.000Z');
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('ex-final', 'ex-player', 'ex-home', 'fixture', 1, 'PG', 30, 20, '{"gp":1,"min":30,"reb":5,"ast":6,"tpm":2}', NULL, NULL, '2026-11-20T12:00:00.000Z');
  `);
  generatePredictions(db, {sport: 'basketball', season: '2026/27', horizon: 1, now: '2026-11-24T09:00:00.000Z'});
  db.prepare("UPDATE games SET status = 'final', home_score = 101, away_score = 99, updated_at = '2026-11-25T12:00:00.000Z' WHERE id = 'ex-next'").run();
  db.prepare(`INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
    VALUES ('ex-next', 'ex-player', 'ex-home', 'fixture', 1, 'PG', 31, 22, '{"gp":1,"min":31,"reb":6,"ast":7,"tpm":2}', NULL, NULL, '2026-11-25T12:00:00.000Z')`).run();
  settlePredictions(db, {now: '2026-11-25T13:00:00.000Z'});
}

test('an excluded forecast leaves evaluation, training and player history', () => {
  const db = openDb(':memory:');
  fixture(db);
  const before = evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'}).totals.predictions;
  assert.equal(before, 1);
  db.prepare("UPDATE player_predictions SET excluded_reason = 'identity-fusion test'").run();
  assert.equal(evaluatePredictions(db, {sport: 'basketball', season: '2026/27', scope: 'season'}).totals.predictions, 0);
  assert.equal(listPredictionTrainingRows(db, {sport: 'basketball', season: '2026/27'}).length, 0);
  const history = listPlayerPredictionHistory(db, {sport: 'basketball', season: '2026/27', playerId: 'ex-player', limit: 50});
  assert.equal(history.rows.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM player_predictions').get().n, 1, 'the row stays in the ledger');
  db.close();
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/prediction-exclusions.test.js`
Expected: FAIL with `no such column: excluded_reason`. (`listPlayerPredictionHistory` returns its rows under `rows`, `server/prediction-queries.js:408`.)

- [ ] **Step 3: Add the migration and the filters**

Create `server/migrations/008-prediction-exclusions.sql`:

```sql
-- A forecast whose inputs were wrong (for example two players fused into one record) stays in the
-- ledger for audit but is excluded from every metric, training export and player history.
ALTER TABLE player_predictions ADD COLUMN excluded_reason TEXT;
```

In `server/prediction-evaluation.js`, change both occurrences of
`WHERE pp.run_id IN (${runIds.map(() => '?').join(', ')})`
to
`WHERE pp.excluded_reason IS NULL AND pp.run_id IN (${runIds.map(() => '?').join(', ')})`.

In `server/prediction-health.js`, change `WHERE pp.run_id = ? AND pp.actual_json IS NOT NULL` to
`WHERE pp.run_id = ? AND pp.actual_json IS NOT NULL AND pp.excluded_reason IS NULL`, and change
`WHERE pr.sport = ? AND pr.season = ? AND pr.model_name = ? AND pr.model_version = ? AND pp.actual_json IS NOT NULL)` to
`WHERE pr.sport = ? AND pr.season = ? AND pr.model_name = ? AND pr.model_version = ? AND pp.actual_json IS NOT NULL AND pp.excluded_reason IS NULL)`.

In `server/prediction-training.js:35`:

```js
  const clauses = ['pp.actual_json IS NOT NULL', 'pp.excluded_reason IS NULL', 'pr.sport = ?', 'pr.season = ?'];
```

In `server/prediction-queries.js:400`:

```js
    WHERE pp.player_id = ? AND pr.sport = ? AND pr.season = ? AND pp.excluded_reason IS NULL
```

In `test/migrations.test.js`, change the three migration counts from `7` to `8`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/prediction-exclusions.test.js test/migrations.test.js`
Expected: PASS.

- [ ] **Step 5: Run the full suite and the architecture check**

Run: `npm test && npm run architecture:check`
Expected: 0 failures; `ARCHITECTURE CHECK: PASS`.

---

### Task 3: Declarative, transactional identity repair

**Files:**
- Create: `server/repair-player-identity.js`
- Create: `scripts/repair-player-identity.js` (CLI)
- Create: `test/repair-player-identity.test.js`
- Modify: `package.json` (script `repair-player-identity`)

**Interfaces:**
- Consumes: `excluded_reason` (Task 2); `refreshPreferredNames(db, {season})` from `server/player-names.js`; `rebuildCurrentBasketballDataset(db, {season, now})` from `server/rebuild-basketball-history.js`; `settlePredictions(db, {now})` from `server/predictions.js`; `backupDatabase(dbPath, now)` from `server/migrations.js`.
- Produces: `planIdentityRepair(db, spec) -> {status: 'ready' | 'already-applied', changes}`; throws `Error('repair precondition failed: ...')` on any partial or unexpected state. `applyIdentityRepair(db, spec, {now}) -> {status: 'applied' | 'already-applied', changes, before}`.

Spec shape (JSON):

```json
{
  "id": "2026-11-27-split-jalen-jaylin-williams",
  "season": "2026/27",
  "keepPlayerId": "230f0006-677d-4d58-926b-549d1adabe53",
  "splitPlayerId": "36e655a4-ab22-52e8-872c-4d4d3142a0b8",
  "aliases": [{"provider": "espn-schedule", "providerPlayerId": "4593803"}, {"provider": "flashscore-web", "providerPlayerId": "flashscore-player-4G5tbqUi"}],
  "linesToSplit": [{"gameId": "...", "minutes": 30, "points": 12}],
  "linesToRestore": [{"game_id": "...", "team_id": "...", "provider": "...", "started": 0, "position": null, "minutes": 17, "points": 5, "counts_json": "{}", "rating": null, "source_url": null, "played": 1, "availability_status": "played", "not_played_reason": null}],
  "injuryProviderPlayerId": "4593803",
  "evidenceAthleteId": "4593803",
  "forecastsToSplit": ["..."],
  "forecastsToRestore": [{"id": "...", "run_id": "...", "game_id": "...", "generated_at": "...", "cutoff_at": "...", "feature_snapshot_json": "{}", "minutes_json": "{}", "production_json": "{}", "probabilities_json": "{}", "actual_json": null, "actual_recorded_at": null}],
  "forecastsToExclude": {"ids": ["..."], "reason": "identity fusion 2026-11-26: inputs mixed Jalen and Jaylin Williams"}
}
```

- [ ] **Step 1: Write the failing tests**

Create `test/repair-player-identity.test.js`. The fixture reproduces the fused state in miniature: record `keep` holds both athletes' aliases, one of the other athlete's lines, one of the other athlete's forecasts, one evidence row naming the other athlete, and one contaminated forecast.

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {planIdentityRepair, applyIdentityRepair} = require('../server/repair-player-identity');

function fusedFixture() {
  const db = openDb(':memory:');
  db.exec(`
    INSERT INTO canonical_teams (id, sport, league, name, active) VALUES ('okc', 'basketball', 'NBA', 'Thunder', 1), ('opp', 'basketball', 'NBA', 'Opponent', 1);
    INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES
      ('keep', 'basketball', 'Jaylin Williams', NULL, '2026-11-24T00:00:00.000Z'),
      ('split', 'basketball', 'Jalen Williams', NULL, '2026-11-26T00:00:00.000Z');
    INSERT INTO games (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at) VALUES
      ('g-shared', 'basketball', 'NBA', '2026/27', '2026-10-21T00:00:00.000Z', 'final', 'okc', 'opp', 110, 100, 'flashscore-web', '2026-10-21T06:00:00.000Z'),
      ('g-next', 'basketball', 'NBA', '2026/27', '2026-11-28T00:00:00.000Z', 'scheduled', 'okc', 'opp', NULL, NULL, 'espn-schedule', '2026-11-26T06:00:00.000Z');
    INSERT INTO player_aliases VALUES
      ('espn-schedule', 'jaylin-espn', '2026/27', 'keep', 'Jaylin Williams', 'okc', 'name-team', 0.8, NULL),
      ('espn-schedule', 'jalen-espn', '2026/27', 'keep', 'Jalen Williams', 'okc', 'name-team', 0.8, NULL),
      ('flashscore-web', 'jalen-fs', '2026/27', 'keep', 'Jalen Williams', 'okc', 'name-team', 0.8, NULL);
    INSERT INTO player_game_lines (game_id, player_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, updated_at)
      VALUES ('g-shared', 'keep', 'okc', 'flashscore-web', 1, NULL, 30, 12, '{"gp":1,"min":30}', NULL, NULL, '2026-10-21T06:00:00.000Z');
    INSERT INTO player_injury_reports (sport, league, season, provider, provider_injury_id, provider_player_id, provider_team_id, canonical_player_id, canonical_team_id,
      player_name, team_name, reported_status, availability_status, injury_date, short_comment, long_comment, detail, return_date, source_url, observed_at, payload_json)
      VALUES ('basketball', 'NBA', '2026/27', 'espn-injuries', 'inj-1', 'jalen-espn', 'okc', 'keep', 'okc', 'Jalen Williams', 'Thunder', 'out', 'out', NULL, NULL, NULL, 'Leg', NULL, NULL, '2026-11-26T07:00:00.000Z', '{}');
    INSERT INTO player_availability_evidence (game_id, player_id, status, expected_role, starter_status, source, source_url, observed_at, confidence, payload_json)
      VALUES ('g-next', 'keep', 'out', NULL, 'unknown', 'espn-injuries', NULL, '2026-11-26T07:00:00.000Z', 0.9, '{"athlete":{"links":[{"href":"https://www.espn.com/nba/player/_/id/jalen-espn/jalen-williams"}]}}');
    INSERT INTO prediction_runs (id, sport, league, season, model_name, model_version, horizon, generated_at, cutoff_at, status, config_json) VALUES
      ('run-before', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-24T22:00:00.000Z', '2026-11-24T22:00:00.000Z', 'succeeded', '{}'),
      ('run-after', 'basketball', 'NBA', '2026/27', 'rolling-form', '2', 1, '2026-11-26T08:00:00.000Z', '2026-11-26T08:00:00.000Z', 'succeeded', '{}');
    INSERT INTO player_predictions (id, run_id, game_id, player_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at) VALUES
      ('fc-jalen', 'run-before', 'g-next', 'keep', '2026-11-24T22:00:00.000Z', '2026-11-24T22:00:00.000Z', '{"playerId":"keep"}', '{}', '{}', '{}', NULL, NULL),
      ('fc-bad', 'run-after', 'g-next', 'keep', '2026-11-26T08:00:00.000Z', '2026-11-26T08:00:00.000Z', '{"playerId":"keep"}', '{}', '{}', '{}', NULL, NULL);
  `);
  return db;
}

function spec() {
  return {
    id: 'fixture-split', season: '2026/27', keepPlayerId: 'keep', splitPlayerId: 'split',
    aliases: [{provider: 'espn-schedule', providerPlayerId: 'jalen-espn'}, {provider: 'flashscore-web', providerPlayerId: 'jalen-fs'}],
    linesToSplit: [{gameId: 'g-shared', minutes: 30, points: 12}],
    linesToRestore: [{game_id: 'g-shared', team_id: 'okc', provider: 'flashscore-web', started: 0, position: null, minutes: 17, points: 5,
      counts_json: '{"gp":1,"min":17}', rating: null, source_url: null, played: 1, availability_status: 'played', not_played_reason: null}],
    injuryProviderPlayerId: 'jalen-espn',
    evidenceAthleteId: 'jalen-espn',
    forecastsToSplit: ['fc-jalen'],
    forecastsToRestore: [{id: 'fc-jaylin', run_id: 'run-before', game_id: 'g-next', generated_at: '2026-11-24T22:00:00.000Z', cutoff_at: '2026-11-24T22:00:00.000Z',
      feature_snapshot_json: '{"playerId":"deleted-jaylin-id"}', minutes_json: '{}', production_json: '{}', probabilities_json: '{}', actual_json: null, actual_recorded_at: null}],
    forecastsToExclude: {ids: ['fc-bad'], reason: 'identity fusion fixture'},
  };
}

test('a dry run plans the split without writing', () => {
  const db = fusedFixture();
  const plan = planIdentityRepair(db, spec());
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.changes, {aliases: 2, linesMoved: 1, linesRestored: 1, injuryRows: 1, evidenceRows: 1, forecastsMoved: 1, forecastsRestored: 1, forecastsExcluded: 1});
  assert.equal(db.prepare("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jalen-espn'").get().id, 'keep');
  db.close();
});

test('applying separates every row and loses nothing', () => {
  const db = fusedFixture();
  const result = applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'});
  assert.equal(result.status, 'applied');
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  assert.equal(one("SELECT canonical_player_id AS id, resolution FROM player_aliases WHERE provider_player_id = 'jalen-espn'").id, 'split');
  assert.equal(one("SELECT resolution FROM player_aliases WHERE provider_player_id = 'jalen-fs'").resolution, 'reviewed');
  assert.equal(one("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jaylin-espn'").id, 'keep');
  assert.equal(one("SELECT minutes FROM player_game_lines WHERE game_id = 'g-shared' AND player_id = 'split'").minutes, 30);
  assert.equal(one("SELECT minutes FROM player_game_lines WHERE game_id = 'g-shared' AND player_id = 'keep'").minutes, 17);
  assert.equal(one("SELECT canonical_player_id AS id FROM player_injury_reports WHERE provider_player_id = 'jalen-espn'").id, 'split');
  assert.equal(one("SELECT player_id AS id FROM player_availability_evidence WHERE game_id = 'g-next'").id, 'split');
  assert.equal(one("SELECT player_id AS id, json_extract(feature_snapshot_json, '$.playerId') AS snap FROM player_predictions WHERE id = 'fc-jalen'").snap, 'split');
  assert.equal(one("SELECT player_id AS id FROM player_predictions WHERE id = 'fc-jaylin'").id, 'keep');
  assert.equal(one("SELECT excluded_reason AS r FROM player_predictions WHERE id = 'fc-bad'").r, 'identity fusion fixture');
  assert.equal(one('SELECT COUNT(*) AS n FROM player_predictions').n, 3, 'two original rows plus one restored');
  assert.ok(Array.isArray(result.before.lines) && result.before.lines.length === 1, 'before-images are returned for the repair log');
  db.close();
});

test('a second apply is a no-op', () => {
  const db = fusedFixture();
  applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'});
  const again = applyIdentityRepair(db, spec(), {now: '2026-11-27T13:00:00.000Z'});
  assert.equal(again.status, 'already-applied');
  db.close();
});

test('an unexpected state aborts before any write', () => {
  const db = fusedFixture();
  db.prepare("UPDATE player_game_lines SET minutes = 29 WHERE game_id = 'g-shared'").run();
  assert.throws(() => applyIdentityRepair(db, spec(), {now: '2026-11-27T12:00:00.000Z'}), /repair precondition failed/);
  assert.equal(db.prepare("SELECT canonical_player_id AS id FROM player_aliases WHERE provider_player_id = 'jalen-espn'").get().id, 'keep');
  db.close();
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/repair-player-identity.test.js`
Expected: FAIL with `Cannot find module '../server/repair-player-identity'`.

- [ ] **Step 3: Write the repair module**

Create `server/repair-player-identity.js`:

```js
'use strict';

// Splits two athletes that an old automatic merge fused into one canonical record.
// The spec names every row to move, restore or flag. Preconditions are checked inside the
// write transaction; any surprise aborts with no writes. A second run reports already-applied.

const {refreshPreferredNames} = require('./player-names');
const {rebuildCurrentBasketballDataset} = require('./rebuild-basketball-history');
const {settlePredictions} = require('./predictions');

const LINE_COLUMNS = ['game_id', 'player_id', 'team_id', 'provider', 'started', 'position', 'minutes', 'points', 'counts_json',
  'rating', 'source_url', 'updated_at', 'played', 'availability_status', 'not_played_reason'];
const FORECAST_COLUMNS = ['id', 'run_id', 'game_id', 'player_id', 'generated_at', 'cutoff_at', 'feature_snapshot_json',
  'minutes_json', 'production_json', 'probabilities_json', 'actual_json', 'actual_recorded_at'];

function fail(message) {
  throw new Error(`repair precondition failed: ${message}`);
}

function evidenceMatch(spec) {
  return `%/id/${spec.evidenceAthleteId}/%`;
}

function isApplied(db, spec) {
  const aliasesMoved = spec.aliases.every(alias => db.prepare(
    'SELECT canonical_player_id AS id FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?',
  ).get(alias.provider, alias.providerPlayerId, spec.season)?.id === spec.splitPlayerId);
  const restored = spec.forecastsToRestore.every(row => db.prepare('SELECT 1 AS found FROM player_predictions WHERE id = ?').get(row.id));
  return aliasesMoved && restored;
}

function planIdentityRepair(db, spec) {
  if (isApplied(db, spec)) return {status: 'already-applied', changes: null};
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  for (const id of [spec.keepPlayerId, spec.splitPlayerId]) {
    if (!one('SELECT 1 AS found FROM canonical_players WHERE id = ?', id)) fail(`canonical player ${id} is missing`);
  }
  for (const alias of spec.aliases) {
    const row = one('SELECT canonical_player_id AS id FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?', alias.provider, alias.providerPlayerId, spec.season);
    if (row?.id !== spec.keepPlayerId) fail(`alias ${alias.provider}/${alias.providerPlayerId} is not on the fused record`);
  }
  for (const line of spec.linesToSplit) {
    const row = one('SELECT minutes, points FROM player_game_lines WHERE game_id = ? AND player_id = ?', line.gameId, spec.keepPlayerId);
    if (!row || row.minutes !== line.minutes || row.points !== line.points) fail(`line ${line.gameId} does not match ${line.minutes} min ${line.points} pts`);
    if (one('SELECT 1 AS found FROM player_game_lines WHERE game_id = ? AND player_id = ?', line.gameId, spec.splitPlayerId)) fail(`split record already has a line in ${line.gameId}`);
  }
  const splitGames = new Set(spec.linesToSplit.map(line => line.gameId));
  for (const row of spec.linesToRestore) {
    if (!splitGames.has(row.game_id)) fail(`restored line ${row.game_id} is not one of the moved games`);
  }
  const injuryRows = one('SELECT COUNT(*) AS n FROM player_injury_reports WHERE provider_player_id = ? AND canonical_player_id = ?', spec.injuryProviderPlayerId, spec.keepPlayerId).n;
  const evidenceRows = one('SELECT COUNT(*) AS n FROM player_availability_evidence WHERE player_id = ? AND payload_json LIKE ?', spec.keepPlayerId, evidenceMatch(spec)).n;
  const evidenceConflicts = one(`SELECT COUNT(*) AS n FROM player_availability_evidence e
    JOIN player_availability_evidence s ON s.game_id = e.game_id AND s.source = e.source AND s.observed_at = e.observed_at AND s.player_id = ?
    WHERE e.player_id = ? AND e.payload_json LIKE ?`, spec.splitPlayerId, spec.keepPlayerId, evidenceMatch(spec)).n;
  if (evidenceConflicts) fail(`${evidenceConflicts} evidence rows would collide on the split record`);
  for (const id of spec.forecastsToSplit) {
    if (one('SELECT player_id AS id FROM player_predictions WHERE id = ?', id)?.id !== spec.keepPlayerId) fail(`forecast ${id} is not on the fused record`);
  }
  for (const row of spec.forecastsToRestore) {
    if (one('SELECT 1 AS found FROM player_predictions WHERE id = ?', row.id)) fail(`forecast ${row.id} already exists`);
  }
  for (const id of spec.forecastsToExclude.ids) {
    if (one('SELECT player_id AS id FROM player_predictions WHERE id = ?', id)?.id !== spec.keepPlayerId) fail(`forecast ${id} to exclude is not on the fused record`);
  }
  return {status: 'ready', changes: {
    aliases: spec.aliases.length,
    linesMoved: spec.linesToSplit.length,
    linesRestored: spec.linesToRestore.length,
    injuryRows,
    evidenceRows,
    forecastsMoved: spec.forecastsToSplit.length,
    forecastsRestored: spec.forecastsToRestore.length,
    forecastsExcluded: spec.forecastsToExclude.ids.length,
  }};
}

function beforeImages(db, spec) {
  const inList = values => values.map(() => '?').join(', ');
  return {
    aliases: spec.aliases.map(alias => db.prepare('SELECT * FROM player_aliases WHERE provider = ? AND provider_player_id = ? AND season = ?').get(alias.provider, alias.providerPlayerId, spec.season)),
    lines: db.prepare(`SELECT * FROM player_game_lines WHERE player_id = ? AND game_id IN (${inList(spec.linesToSplit)})`).all(spec.keepPlayerId, ...spec.linesToSplit.map(line => line.gameId)),
    injuryReports: db.prepare('SELECT * FROM player_injury_reports WHERE provider_player_id = ? AND canonical_player_id = ?').all(spec.injuryProviderPlayerId, spec.keepPlayerId),
    evidence: db.prepare('SELECT * FROM player_availability_evidence WHERE player_id = ? AND payload_json LIKE ?').all(spec.keepPlayerId, evidenceMatch(spec)),
    forecasts: db.prepare(`SELECT * FROM player_predictions WHERE id IN (${inList([...spec.forecastsToSplit, ...spec.forecastsToExclude.ids])})`).all(...spec.forecastsToSplit, ...spec.forecastsToExclude.ids),
  };
}

function applyIdentityRepair(db, spec, {now = new Date().toISOString()} = {}) {
  db.exec('BEGIN IMMEDIATE');
  let plan;
  let before;
  try {
    plan = planIdentityRepair(db, spec);
    if (plan.status === 'already-applied') {
      db.exec('ROLLBACK');
      return {status: 'already-applied', changes: null, before: null};
    }
    before = beforeImages(db, spec);
    for (const alias of spec.aliases) {
      db.prepare(`UPDATE player_aliases SET canonical_player_id = ?, resolution = 'reviewed', confidence = 1
        WHERE provider = ? AND provider_player_id = ? AND season = ?`).run(spec.splitPlayerId, alias.provider, alias.providerPlayerId, spec.season);
    }
    for (const line of spec.linesToSplit) {
      db.prepare('UPDATE player_game_lines SET player_id = ?, updated_at = ? WHERE game_id = ? AND player_id = ?').run(spec.splitPlayerId, now, line.gameId, spec.keepPlayerId);
    }
    const insertLine = db.prepare(`INSERT INTO player_game_lines (${LINE_COLUMNS.join(', ')}) VALUES (${LINE_COLUMNS.map(() => '?').join(', ')})`);
    for (const row of spec.linesToRestore) {
      insertLine.run(...LINE_COLUMNS.map(column => (column === 'player_id' ? spec.keepPlayerId : column === 'updated_at' ? now : row[column] ?? null)));
    }
    db.prepare('UPDATE player_injury_reports SET canonical_player_id = ? WHERE provider_player_id = ? AND canonical_player_id = ?').run(spec.splitPlayerId, spec.injuryProviderPlayerId, spec.keepPlayerId);
    db.prepare('UPDATE player_availability_evidence SET player_id = ? WHERE player_id = ? AND payload_json LIKE ?').run(spec.splitPlayerId, spec.keepPlayerId, evidenceMatch(spec));
    for (const id of spec.forecastsToSplit) {
      db.prepare("UPDATE player_predictions SET player_id = ?, feature_snapshot_json = json_set(feature_snapshot_json, '$.playerId', ?) WHERE id = ? AND player_id = ?")
        .run(spec.splitPlayerId, spec.splitPlayerId, id, spec.keepPlayerId);
    }
    const insertForecast = db.prepare(`INSERT INTO player_predictions (${FORECAST_COLUMNS.join(', ')}) VALUES (${FORECAST_COLUMNS.map(() => '?').join(', ')})`);
    for (const row of spec.forecastsToRestore) {
      const snapshot = JSON.stringify({...JSON.parse(row.feature_snapshot_json), playerId: spec.keepPlayerId});
      insertForecast.run(...FORECAST_COLUMNS.map(column => (column === 'player_id' ? spec.keepPlayerId : column === 'feature_snapshot_json' ? snapshot : row[column] ?? null)));
    }
    for (const id of spec.forecastsToExclude.ids) {
      db.prepare('UPDATE player_predictions SET excluded_reason = ? WHERE id = ? AND player_id = ?').run(spec.forecastsToExclude.reason, id, spec.keepPlayerId);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
  // Derived state, regenerated after the commit: public names, the read model, and settlement of
  // forecasts whose lines just changed (re-settled because each line's updated_at is newer).
  refreshPreferredNames(db, {season: spec.season});
  rebuildCurrentBasketballDataset(db, {season: spec.season, now});
  settlePredictions(db, {now});
  return {status: 'applied', changes: plan.changes, before};
}

module.exports = {planIdentityRepair, applyIdentityRepair};
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/repair-player-identity.test.js`
Expected: 4 pass. If `rebuildCurrentBasketballDataset` returns early on the fixture (no final games with lines in coverage), that is fine; the test does not read the read model.

- [ ] **Step 5: Write the CLI**

Create `scripts/repair-player-identity.js`:

```js
'use strict';
// Usage: node scripts/repair-player-identity.js --spec data/repairs/<id>.json [--apply] [--db data/app.db]
// Default is a dry run. --apply takes a full backup first and writes a before-image log beside it.
const fs = require('node:fs');
const path = require('node:path');
const {openDb} = require('../server/db');
const {backupDatabase} = require('../server/migrations');
const {planIdentityRepair, applyIdentityRepair} = require('../server/repair-player-identity');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
}

function main(argv = process.argv.slice(2)) {
  const specPath = argValue(argv, '--spec');
  if (!specPath) throw new Error('--spec is required');
  const dbPath = argValue(argv, '--db') || path.join(__dirname, '..', 'data', 'app.db');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const apply = argv.includes('--apply');
  if (apply) {
    const hour = Number(new Date().toLocaleString('en-GB', {timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false}));
    if (hour === 7 || hour === 8) throw new Error('refusing to run during the 07:30 to 08:30 WAT daily import window');
  }
  const db = openDb(dbPath);
  try {
    if (!apply) {
      process.stdout.write(`${JSON.stringify({dryRun: true, ...planIdentityRepair(db, spec)}, null, 2)}\n`);
      return;
    }
    const backup = backupDatabase(dbPath);
    const now = new Date().toISOString();
    const result = applyIdentityRepair(db, spec, {now});
    const logPath = path.join(path.dirname(dbPath), 'backups', `repair-${spec.id}-${now.replace(/[:.]/g, '-')}.json`);
    if (result.status === 'applied') fs.writeFileSync(logPath, JSON.stringify({spec: spec.id, appliedAt: now, backup, before: result.before}, null, 2));
    process.stdout.write(`${JSON.stringify({status: result.status, changes: result.changes, backup, log: result.status === 'applied' ? logPath : null}, null, 2)}\n`);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try { main(); } catch (error) { process.stderr.write(`Repair failed: ${error.message}\n`); process.exitCode = 1; }
}

module.exports = {main};
```

The hour check is deliberately coarse: it blocks 07:00 to 08:59 WAT, which covers the 07:30 to 08:30 window.

Add to `package.json` `scripts`:

```json
"repair-player-identity": "node --disable-warning=ExperimentalWarning scripts/repair-player-identity.js",
```

- [ ] **Step 6: Run the full suite and the architecture check**

Run: `npm test && npm run architecture:check`
Expected: 0 failures; PASS.

---

### Task 4: Build the spec from the clean backup and apply it to the live database

**Files:**
- Create: `data/repairs/2026-11-27-split-jalen-jaylin-williams.json`
- Create: `scripts/build-jalen-jaylin-spec.sh` (one-off, kept for audit)

**Interfaces:**
- Consumes: Tasks 1 to 3.

- [ ] **Step 1: Write the spec builder**

Create `scripts/build-jalen-jaylin-spec.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
# Builds the Jalen/Jaylin Williams repair spec. Restored rows come from the last clean backup
# (25 Nov 08:29), read with an immutable URI so the backup file is never modified.
BACKUP="file:data/backups/app.db-2026-11-25T08-29-24-744Z.db?immutable=1"
JAYLIN_OLD="10eb4ec5-38a6-4d0d-9467-ce9a973f912e"
GAMES="'bb5220d2-cb71-4f92-91d6-408e1c4dc310','30da4c37-16e1-40c6-807d-281eec526f43','23dea0bd-87a9-41ed-8dec-3a2c3f80e6ea'"
FORECASTS="'98ce2cc2-7752-4e63-a422-ea1b413ae6d6','871e5bfe-c403-46fe-a24d-71e064e334cb','11556518-873c-4330-81fe-73e725886af4','58d3ebf0-8392-4066-9668-6c68cea3a9ae'"
mkdir -p data/repairs
LINES="$(sqlite3 -json "$BACKUP" "SELECT game_id, team_id, provider, started, position, minutes, points, counts_json, rating, source_url, played, availability_status, not_played_reason FROM player_game_lines WHERE player_id = '$JAYLIN_OLD' AND game_id IN ($GAMES) ORDER BY game_id;")"
FORECAST_ROWS="$(sqlite3 -json "$BACKUP" "SELECT id, run_id, game_id, generated_at, cutoff_at, feature_snapshot_json, minutes_json, production_json, probabilities_json, actual_json, actual_recorded_at FROM player_predictions WHERE player_id = '$JAYLIN_OLD' AND id IN ($FORECASTS) ORDER BY id;")"
python3 -I - "$LINES" "$FORECAST_ROWS" > data/repairs/2026-11-27-split-jalen-jaylin-williams.json <<'PY'
import json, sys
lines, forecasts = json.loads(sys.argv[1]), json.loads(sys.argv[2])
assert len(lines) == 3, f'expected 3 restored lines, got {len(lines)}'
assert len(forecasts) == 4, f'expected 4 restored forecasts, got {len(forecasts)}'
print(json.dumps({
  "id": "2026-11-27-split-jalen-jaylin-williams",
  "season": "2026/27",
  "keepPlayerId": "230f0006-677d-4d58-926b-549d1adabe53",
  "splitPlayerId": "36e655a4-ab22-52e8-872c-4d4d3142a0b8",
  "aliases": [{"provider": "espn-schedule", "providerPlayerId": "4593803"},
              {"provider": "flashscore-web", "providerPlayerId": "flashscore-player-4G5tbqUi"}],
  "linesToSplit": [{"gameId": "bb5220d2-cb71-4f92-91d6-408e1c4dc310", "minutes": 30, "points": 12},
                   {"gameId": "30da4c37-16e1-40c6-807d-281eec526f43", "minutes": 33, "points": 21},
                   {"gameId": "23dea0bd-87a9-41ed-8dec-3a2c3f80e6ea", "minutes": 32, "points": 8}],
  "linesToRestore": lines,
  "injuryProviderPlayerId": "4593803",
  "evidenceAthleteId": "4593803",
  "forecastsToSplit": ["9bca7cc0-5b5a-4a9d-9d68-10dc82f7ab50", "487d28e7-dd40-486c-9985-e883a4925459",
                       "2e516154-e1d1-4095-9479-3905dc2de866", "765f2f10-0a56-405d-a2c9-0219782ab953"],
  "forecastsToRestore": forecasts,
  "forecastsToExclude": {"ids": ["80d02990-0cc0-482b-b944-7bd59c00e6fb", "63793920-b461-444f-b3eb-f72a6b9acdb6",
                                 "a3671191-06eb-4ad0-b8bb-7741578da07e", "b3cf3cb4-d133-4439-a0ef-077962f94fe1",
                                 "8c2ffcc5-3fb1-4309-8f4c-e0175d1e06f7", "63d74c80-632f-4c60-b24e-a5384865fad0"],
                         "reason": "identity fusion 2026-11-26: inputs mixed Jalen and Jaylin Williams (minutes and injury)"}
}, indent=2))
PY
echo "wrote data/repairs/2026-11-27-split-jalen-jaylin-williams.json"
```

Run: `bash scripts/build-jalen-jaylin-spec.sh`
Expected: `wrote data/repairs/2026-11-27-split-jalen-jaylin-williams.json`. The restored lines show 17 min 5 pts, 15 min 3 pts and 5 min 0 pts.

- [ ] **Step 2: Dry run against the live database**

Run: `npm run repair-player-identity -- --spec data/repairs/2026-11-27-split-jalen-jaylin-williams.json`
Expected:

```json
{
  "dryRun": true,
  "status": "ready",
  "changes": {"aliases": 2, "linesMoved": 3, "linesRestored": 3, "injuryRows": 10, "evidenceRows": 38,
              "forecastsMoved": 4, "forecastsRestored": 4, "forecastsExcluded": 6}
}
```

If any count differs, stop. The daily import may have changed state since 27 Nov; re-run the evidence queries in this plan before editing the spec.

- [ ] **Step 3: Get the user's explicit go-ahead**

Show the dry-run output and state: the repair writes to the live database and is reversible from the backups plus the before-image log. Disk: the first open after Task 2 applies migration 008, which takes its own automatic backup, and `--apply` takes another. That is two backups of about 360 MB each, so check `df -h .` shows at least 1 GB free. Wait for a clear yes.

- [ ] **Step 4: Apply outside the import window**

Run: `npm run repair-player-identity -- --spec data/repairs/2026-11-27-split-jalen-jaylin-williams.json --apply`
Expected: `"status": "applied"`, with the backup path and log path printed. A second run prints `"status": "already-applied"`.

- [ ] **Step 5: Verify against the invariant**

Run each query and compare it with the expected result:

```bash
sqlite3 -readonly -header -column data/app.db "
SELECT p.display_name, a.provider, a.provider_player_id, a.resolution FROM player_aliases a JOIN canonical_players p ON p.id = a.canonical_player_id
WHERE a.season = '2026/27' AND p.id IN ('230f0006-677d-4d58-926b-549d1adabe53','36e655a4-ab22-52e8-872c-4d4d3142a0b8') ORDER BY 1, 2;"
```
Expected: Jaylin holds `4432823`, `flashscore-player-jD1xaPEo` and his Basketball-Reference id. Jalen holds `4593803`, `flashscore-player-4G5tbqUi` and `br:OKC:jalen-williams`.

```bash
sqlite3 -readonly -header -column data/app.db "
SELECT p.display_name, COUNT(*) games, ROUND(AVG(l.minutes),1) mpg FROM player_game_lines l JOIN canonical_players p ON p.id = l.player_id
WHERE l.player_id IN ('230f0006-677d-4d58-926b-549d1adabe53','36e655a4-ab22-52e8-872c-4d4d3142a0b8') GROUP BY 1;"
```
Expected: Jalen Williams 3 games (about 31.7 mpg). Jaylin Williams 10 lines: the 6 kept Flashscore lines (27 and 29 Oct; 1, 3, 19 and 21 Nov), the 3 restored lines (21, 23 and 26 Oct) and the 22 Nov ESPN DNP. That matches the clean backup's 9 Flashscore games plus the DNP.

```bash
sqlite3 -readonly data/app.db "
SELECT 'fused records left', COUNT(*) FROM (SELECT canonical_player_id FROM player_aliases WHERE season = '2026/27' AND resolution <> 'unresolved'
  GROUP BY canonical_player_id, provider HAVING COUNT(DISTINCT provider_player_id) > 1);
SELECT 'excluded forecasts', COUNT(*) FROM player_predictions WHERE excluded_reason IS NOT NULL;
SELECT 'jalen evidence', COUNT(*) FROM player_availability_evidence WHERE player_id = '36e655a4-ab22-52e8-872c-4d4d3142a0b8';"
```
Expected: 0 fused records, 6 excluded forecasts, 38 Jalen evidence rows.

Untouched-data check: compare the totals from before Step 4 (`player_game_lines` rows, `player_predictions` rows, and the sum of points for all other players) with the totals after. Lines rise by exactly 3 and forecasts by exactly 4; the points sum for every other player is unchanged.

- [ ] **Step 6: Visual check (saved preference)**

Run the check server on a copy of the database (`sqlite3 data/app.db ".backup '<scratchpad>/view-check.db'"`, port 3001). Screenshot Jalen Williams's profile (3 games, Out, ankle, headshot) and Jaylin Williams's profile (10 lines, DNP back spasms on 22 Nov, Available), on desktop and at 375 px, in light and dark. Confirm the Thunder roster lists both players once and that no page scrolls sideways at 375 px.

- [ ] **Step 7: Full regression**

Run: `npm test && npm run architecture:check && npm run performance:smoke`
Expected: all pass. The performance smoke needs the server running on port 3000; restart `npm start` first so it loads the Task 1 to 3 code.

---

## Whole-plan coherence check

1. **Does any step change a player, game, team or forecast outside the two records?** No. Every UPDATE and INSERT in `applyIdentityRepair` filters on `keepPlayerId`, on named ids, or on `provider_player_id = '4593803'`. The read-model rebuild and preferred-name refresh are derived and idempotent. `settlePredictions` touches only forecasts whose line `updated_at` is newer than their settlement time: the moved and restored lines. No other player's forecast is in those three October games, because forecasting began on 24 Nov.
2. **Can a re-run or an interleaved import corrupt state?** `BEGIN IMMEDIATE` blocks a concurrent writer. The CLI refuses the import window. Preconditions re-run inside the transaction, a second apply is a no-op, and a partial state aborts. After the repair, the daily import finds Jalen's ESPN id on `36e655a4` through `getPlayerAlias` (`server/identity.js:31`), so the next promotion routes his rows correctly.
3. **Can the old failure recur?** Task 1 blocks both paths that produced it: merging two records with distinct same-provider athletes or a shared game, and name-matching onto a record that already holds another athlete from that provider. Re-running `reconcileReviewedPlayerAliases` daily is safe under the guard.
4. **Is anything irreversible?** Nothing is deleted. The full backup and the before-image log allow a complete rollback. The only overwritten values are alias pointers, line and forecast `player_id`, one snapshot field (`playerId`), and `excluded_reason`; the before-images record all of them.
5. **Collective check against the governing invariant:** aliases, lines, injury rows, evidence and forecasts are each assigned to exactly one athlete, deleted rows are restored, contaminated forecasts are excluded rather than rewritten, and derived tables are rebuilt. The invariant holds.

## Out of scope (separate follow-ups)

- Re-generating forecasts for upcoming Jalen and Jaylin games: the next scheduled predict run does this with clean inputs.
- The remaining audit items (16 zero-minute "played" lines, 55 missing ages, the stale football Live dataset).
