# Milestone A Canonical Data Platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a canonical, source-audited NBA game-data platform that safely imports 2026/27 fixtures and player box scores every day, normalizes the existing NBA history, and removes fabricated basketball positions without breaking the current dashboard.

**Architecture:** Provider adapters emit one `NormalizedNbaBatch` contract. A validation layer resolves canonical identities and positions outside the database transaction, then an atomic promotion writes aliases, games, observations, and player-game lines. The existing aggregate tables remain a compatibility read model rebuilt only after promotion succeeds.

**Tech Stack:** Node.js 22.13+, `node:sqlite`, built-in `fetch`, `node:crypto`, JSON provider fixtures, Node's built-in test runner, the existing single-page dashboard, and a Codex skill plus scheduled automation.

---

## Before implementation

### Fixed product and safety constraints

- Preserve `data/app.db`, all existing aggregate tables, and all historical datasets, including basketball dataset IDs 1–7 and 49.
- Make a timestamped database backup before the first pending migration is applied.
- Store timestamps in UTC; display and schedule operational work in `Africa/Lagos`.
- Never log, serialize, or store API keys or authorization headers.
- Use `PSL_BASKETBALL_SOURCE=auto` as the operational default.
- Treat an API-NBA attempt and its Flashscore fallback as separate `import_runs` linked by `fallback_from_run_id`.
- Keep provider-reported `points` authoritative; shooting components are independent validation evidence.
- Store missing canonical positions as `NULL`. Use `UN` only in the legacy aggregate bridge, render it as `—`, and never substitute `SF`.
- Use Google only as a manual discovery aid; never persist search snippets as position evidence.
- Do not add predictions, odds ingestion, bet placement, or team forecasts in Milestone A.
- The workspace is not currently a Git repository. Do not initialize Git. Where this plan says “checkpoint,” commit only if `.git` exists; otherwise record test output and continue without a commit.

### Normalized batch contract

All three ingestion paths—API-NBA daily, Flashscore daily, and historical backfill—must produce this shape before touching canonical tables:

```js
{
  sport: 'basketball',
  league: 'NBA',
  season: '2026/27',
  provider: 'api-nba',
  fetchedAt: '2026-11-24T09:00:00.000Z',
  requestedDate: '2026-11-24',
  teams: [{providerTeamId, name, sourceUrl}],
  games: [{
    providerGameId,
    scheduledAt,
    status,
    homeProviderTeamId,
    awayProviderTeamId,
    homeScore,
    awayScore,
    sourceUrl,
    payload,
    playerLines: [{
      providerPlayerId,
      providerName,
      providerTeamId,
      birthDate,
      started,
      rawPosition,
      positionEvidence,
      minutes,
      points,
      counts,
      rating,
      sourceUrl
    }]
  }]
}
```

`status` is one of `scheduled`, `live`, `final`, `postponed`, or `cancelled`. `positionEvidence`, when present, contains `source`, `rawPosition`, `sourceUrl`, and `retrievedAt`. `counts` uses the existing basketball count keys: `gp`, `min`, `fga`, `fgm`, `tpa`, `tpm`, `fta`, `ftm`, `reb`, `ast`, `stl`, `blk`, and `tov`.

## File map

### New production files

- `server/nba-batch.js` — normalized batch validation primitives and status mapping.
- `server/migrations.js` — versioned migration runner and pre-migration backup.
- `server/migrations/001-canonical-nba.sql` — additive canonical schema.
- `server/canonical-store.js` — canonical reads/writes and import-run lifecycle.
- `server/identity.js` — safe team, player, and game identity resolution.
- `server/positions.js` — deterministic position mapping and evidence precedence.
- `server/promote-nba-batch.js` — hard validation, warnings, atomic promotion, and rollback.
- `server/providers/api-nba-daily.js` — incremental API-NBA fixtures and box-score adapter.
- `server/providers/flashscore-daily.js` — permitted Flashscore capture parser and adapter.
- `server/import-nba-daily.js` — deterministic CLI and clean provider fallback.
- `server/backfill-nba-canonical.js` — historical snapshot-to-batch adapter.
- `server/rebuild-basketball-history.js` — canonical-to-legacy read-model rebuild.
- `data/player-position-overrides.json` — reviewed, sourced manual position evidence.
- `docs/providers/flashscore-daily-contract.md` — capture requirements and feasibility result.

### New tests and fixtures

- `test/nba-batch.test.js`
- `test/migrations.test.js`
- `test/canonical-store.test.js`
- `test/identity.test.js`
- `test/positions.test.js`
- `test/promote-nba-batch.test.js`
- `test/api-nba-daily.test.js`
- `test/flashscore-daily.test.js`
- `test/import-nba-daily.test.js`
- `test/backfill-nba-canonical.test.js`
- `test/fixtures/api-nba-daily-fixtures.json`
- `test/fixtures/api-nba-daily-player-stats.json`
- `test/fixtures/flashscore-daily-capture.json`

### Existing files to modify

- `server/db.js`
- `server/providers/api-nba.js`
- `server/providers/flashscore.js`
- `server/history.js`
- `server/aggregate.js`
- `server/dataset.js`
- `server/index.js`
- `public/index.html`
- `package.json`
- `.env.example`
- `README.md`

---

### Task 1: Lock the normalized provider contract and pass the feasibility gate

**Files:**

- Create: `server/nba-batch.js`
- Create: `test/nba-batch.test.js`
- Create: `test/fixtures/api-nba-daily-fixtures.json`
- Create: `test/fixtures/api-nba-daily-player-stats.json`
- Create: `test/fixtures/flashscore-daily-capture.json`
- Create: `docs/providers/flashscore-daily-contract.md`

- [ ] **Step 1: Write contract tests before implementation**

Cover these exact cases in `test/nba-batch.test.js`:

1. `normalizeGameStatus(1)` and `normalizeGameStatus('scheduled')` return `scheduled`.
2. API-NBA short status `2` maps to `live`, `3` maps to `final`, `4` maps to `postponed`, and `5` maps to `cancelled`.
3. Unknown provider status throws an error containing `unsupported game status`.
4. `assertNormalizedNbaBatch` accepts a scheduled game with no score and no player lines.
5. It accepts a final game with both scores and at least one line for each participating team.
6. It rejects duplicate provider game IDs, duplicate `(providerGameId, providerPlayerId)` lines, a final game without both scores, a line for a third team, and negative or non-finite counts.
7. It accepts `rawPosition: null` and does not invent a mapped position.

Run:

```sh
npm test -- --test-name-pattern="normalized NBA batch|game status"
```

Expected: the new test file fails because `server/nba-batch.js` does not exist.

- [ ] **Step 2: Implement the contract**

Export exactly:

```js
module.exports = {
  GAME_STATUSES,
  BASKETBALL_COUNT_KEYS,
  normalizeGameStatus,
  assertNormalizedNbaBatch,
};
```

The assertion returns a deeply normalized copy; it must not mutate provider input. It validates ISO timestamps with `Date.parse`, finite non-negative numeric counts, team membership, and provider-ID uniqueness. It must not perform canonical database resolution.

- [ ] **Step 3: Save sanitized representative fixtures**

The API fixtures must include one scheduled game, one final game, one postponed game, and player stats containing a reported PTS/component mismatch. The Flashscore fixture must include the same categories plus a stable match ID, stable player href/ID, team IDs, final score, and player table. Fixtures must not contain cookies, tokens, authorization headers, or personal browser state.

- [ ] **Step 4: Run the read-only live feasibility probe**

Use the configured API-NBA key, if present, only for a small capability check. Confirm the subscription can read NBA 2026 fixtures, final scores, and player statistics. Test the permitted unattended Flashscore path without relying on an already-open browser tab. Record in `docs/providers/flashscore-daily-contract.md`:

- exact captured fields and stable IDs;
- request/capture pacing;
- whether fixtures, final scores, complete player tables, profiles or rosters, and source URLs are available;
- the result of 20 representative position checks;
- whether unattended daily capture is feasible.

If unattended Flashscore capture is not feasible, explicitly mark the fallback `manual-required`. Continue implementing the parser and CLI, but make the scheduler report a failed fallback instead of claiming success.

- [ ] **Step 5: Verify and checkpoint**

Run:

```sh
npm test -- --test-name-pattern="normalized NBA batch|game status"
npm test
```

Expected: all contract tests and the pre-existing suite pass.

Checkpoint label: `feat: define canonical NBA batch contract`

---

### Task 2: Add versioned, backed-up database migrations

**Files:**

- Create: `server/migrations.js`
- Create: `server/migrations/001-canonical-nba.sql`
- Create: `test/migrations.test.js`
- Modify: `server/db.js`

- [ ] **Step 1: Write migration tests**

Use a temporary on-disk database, not `:memory:`, and verify:

1. `pendingMigrations(db)` returns migration 1 on a current-schema database.
2. `backupDatabase(dbPath, now)` creates `data/backups/<basename>-<UTC timestamp>.db` before migration.
3. Applying migrations creates every table and index below, records version 1 once, and preserves existing `players` and `historical_datasets` rows.
4. Applying migrations a second time is idempotent and creates no second backup when no migration is pending.
5. Foreign-key, uniqueness, status, confidence, and home/away constraints reject invalid rows.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/migrations.test.js
```

Expected: fail because the migration runner is absent.

- [ ] **Step 2: Create the complete migration**

`server/migrations/001-canonical-nba.sql` must contain this complete additive schema:

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS canonical_teams (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  UNIQUE (sport, league, name)
);

CREATE TABLE IF NOT EXISTS team_aliases (
  provider TEXT NOT NULL,
  provider_team_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  source_url TEXT,
  PRIMARY KEY (provider, provider_team_id, season)
);

CREATE TABLE IF NOT EXISTS canonical_players (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  display_name TEXT NOT NULL,
  birth_date TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS player_aliases (
  provider TEXT NOT NULL,
  provider_player_id TEXT NOT NULL,
  season TEXT NOT NULL,
  canonical_player_id TEXT NOT NULL REFERENCES canonical_players(id),
  provider_name TEXT NOT NULL,
  canonical_team_id TEXT REFERENCES canonical_teams(id),
  resolution TEXT NOT NULL CHECK (resolution IN ('provider-id', 'reviewed', 'name-team', 'unresolved')),
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  PRIMARY KEY (provider, provider_player_id, season)
);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  league TEXT NOT NULL,
  season TEXT NOT NULL,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  home_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  away_team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  home_score REAL,
  away_score REAL,
  selected_source TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (home_team_id <> away_team_id),
  CHECK (home_score IS NULL OR home_score >= 0),
  CHECK (away_score IS NULL OR away_score >= 0)
);

CREATE INDEX IF NOT EXISTS games_lookup_idx
  ON games (sport, league, season, scheduled_at);

CREATE TABLE IF NOT EXISTS game_sources (
  game_id TEXT NOT NULL REFERENCES games(id),
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  source_url TEXT,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  scheduled_at TEXT NOT NULL,
  home_score REAL,
  away_score REAL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (provider, provider_game_id)
);

CREATE INDEX IF NOT EXISTS game_sources_game_idx ON game_sources (game_id);

CREATE TABLE IF NOT EXISTS game_source_observations (
  provider TEXT NOT NULL,
  provider_game_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  import_run_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'final', 'postponed', 'cancelled')),
  home_score REAL,
  away_score REAL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (provider, provider_game_id, payload_hash),
  FOREIGN KEY (provider, provider_game_id) REFERENCES game_sources(provider, provider_game_id)
);

CREATE TABLE IF NOT EXISTS player_game_lines (
  game_id TEXT NOT NULL REFERENCES games(id),
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  team_id TEXT NOT NULL REFERENCES canonical_teams(id),
  provider TEXT NOT NULL,
  started INTEGER CHECK (started IS NULL OR started IN (0, 1)),
  position TEXT CHECK (position IS NULL OR position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  minutes REAL,
  points REAL,
  counts_json TEXT NOT NULL,
  rating REAL,
  source_url TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (game_id, player_id),
  CHECK (minutes IS NULL OR minutes >= 0),
  CHECK (points IS NULL OR points >= 0)
);

CREATE TABLE IF NOT EXISTS player_positions (
  player_id TEXT NOT NULL REFERENCES canonical_players(id),
  season TEXT NOT NULL,
  primary_position TEXT CHECK (primary_position IS NULL OR primary_position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  secondary_position TEXT CHECK (secondary_position IS NULL OR secondary_position IN ('PG', 'SG', 'SF', 'PF', 'C')),
  source TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  source_url TEXT,
  retrieved_at TEXT NOT NULL,
  PRIMARY KEY (player_id, season),
  CHECK (secondary_position IS NULL OR secondary_position <> primary_position)
);

CREATE TABLE IF NOT EXISTS import_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  season TEXT NOT NULL,
  requested_source TEXT NOT NULL,
  selected_source TEXT,
  fallback_from_run_id TEXT REFERENCES import_runs(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'fallback')),
  fixtures_seen INTEGER NOT NULL DEFAULT 0 CHECK (fixtures_seen >= 0),
  final_games_seen INTEGER NOT NULL DEFAULT 0 CHECK (final_games_seen >= 0),
  canonical_games_changed INTEGER NOT NULL DEFAULT 0 CHECK (canonical_games_changed >= 0),
  player_lines_changed INTEGER NOT NULL DEFAULT 0 CHECK (player_lines_changed >= 0),
  aliases_created INTEGER NOT NULL DEFAULT 0 CHECK (aliases_created >= 0),
  unresolved_identities INTEGER NOT NULL DEFAULT 0 CHECK (unresolved_identities >= 0),
  warning_count INTEGER NOT NULL DEFAULT 0 CHECK (warning_count >= 0),
  summary_json TEXT NOT NULL
);
```

The observation table is the append-only audit companion to the approved `game_sources` latest-state table. Create `game_source_observations` after `import_runs`, or omit its `import_run_id` foreign key as shown; the column is still required and is validated by the store. This ordering avoids disabling foreign keys during migration.

- [ ] **Step 3: Implement the migration runner and backup**

Export exactly:

```js
module.exports = {
  MIGRATIONS,
  pendingMigrations,
  backupDatabase,
  applyMigrations,
};
```

Use `fs.copyFileSync` for the backup, a filename-safe UTC timestamp, and one transaction per migration. Update `openDb(file)` so current base schema initialization happens first and migrations run second. Skip backup for `:memory:` and for a database with no pending migration.

- [ ] **Step 4: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/migrations.test.js
npm test
```

Expected: migrations pass; existing data and tests remain intact.

Checkpoint label: `feat: add canonical NBA schema migrations`

---

### Task 3: Implement canonical storage and import-run lifecycle

**Files:**

- Create: `server/canonical-store.js`
- Create: `test/canonical-store.test.js`

- [ ] **Step 1: Write store tests**

Verify exact behavior for:

- `startImportRun` inserts `running` with zero counters and sanitized summary JSON.
- `finishImportRun` accepts only `succeeded`, `failed`, or `fallback`, sets `finished_at`, and persists counters.
- `putTeamAlias` and `putPlayerAlias` are idempotent for the same canonical ID but reject rebinding an alias to another ID.
- `putGameSource` updates latest state and inserts an observation only when `payload_hash` is new.
- `listGames` filters by season, date range, and status.
- `listImportRuns` returns the primary/fallback relationship.
- serialized summaries containing keys that match `/key|token|authorization|cookie/i` are rejected.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/canonical-store.test.js
```

Expected: fail because the store module is absent.

- [ ] **Step 2: Implement the store API**

Export exactly:

```js
module.exports = {
  startImportRun,
  finishImportRun,
  getTeamAlias,
  putTeamAlias,
  getPlayerAlias,
  putPlayerAlias,
  getGameSource,
  putGameSource,
  listGames,
  listImportRuns,
};
```

All functions accept `db` as the first argument. Generate run IDs and canonical IDs with `crypto.randomUUID()` only in the layer that creates a new entity. Store canonical JSON using recursively sorted object keys before hashing with SHA-256 so an identical payload is idempotent even when provider object-key order changes.

- [ ] **Step 3: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/canonical-store.test.js
npm test
```

Expected: store tests and the full suite pass.

Checkpoint label: `feat: add canonical NBA storage primitives`

---

### Task 4: Resolve teams, players, and games without unsafe merges

**Files:**

- Create: `server/identity.js`
- Create: `test/identity.test.js`
- Create: `data/player-alias-overrides.json`

- [ ] **Step 1: Write identity-resolution tests**

Build tests around two players with the same surname, a traded player, a rescheduled game, and an ambiguous cross-provider name. Assert:

1. An existing `(provider, provider ID, season)` alias wins even if the provider display name changes.
2. A reviewed override maps the provider identity to the specified canonical player.
3. Exact normalized full name plus compatible canonical team and season can create a `name-team` alias.
4. Initial plus surname, surname-only, and fuzzy similarity never merge players automatically.
5. An ambiguous exact name produces a new canonical player with an `unresolved` alias and adds a review issue instead of guessing.
6. A player traded during the season keeps one canonical player ID after a reviewed or provider-ID match; team context on each line remains game-specific.
7. A game alias preserves the canonical game across a schedule change.
8. A provider game without an alias matches only one existing game when league, season, home, away, and a 72-hour schedule window agree; two candidates cause a hard ambiguity error.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/identity.test.js
```

Expected: fail because `server/identity.js` does not exist.

- [ ] **Step 2: Add the reviewed override file**

Start `data/player-alias-overrides.json` with a versioned empty structure that cannot silently merge identities:

```json
{
  "version": 1,
  "aliases": []
}
```

Each later entry must include `provider`, `providerPlayerId`, `season`, `canonicalPlayerId`, `sourceUrl`, `reviewedAt`, and `note`.

- [ ] **Step 3: Implement deterministic identity resolution**

Export exactly:

```js
module.exports = {
  normalizePersonName,
  loadAliasOverrides,
  resolveTeam,
  resolvePlayer,
  resolveGame,
};
```

`normalizePersonName` may normalize Unicode, punctuation, whitespace, and case, but must retain all name tokens. `resolveTeam`, `resolvePlayer`, and `resolveGame` return `{id, created, resolution, confidence, issues}` and accept an injected `idFactory` for deterministic tests. Persist only after the caller has resolved the entire batch.

- [ ] **Step 4: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/identity.test.js
npm test
```

Expected: ambiguous identities remain unmerged and all tests pass.

Checkpoint label: `feat: add safe canonical identity resolution`

---

### Task 5: Resolve real positions and eliminate the fabricated SF fallback

**Files:**

- Create: `server/positions.js`
- Create: `test/positions.test.js`
- Create: `data/player-position-overrides.json`
- Modify: `server/providers/api-nba.js`
- Modify: `server/providers/flashscore.js`
- Modify: `server/history.js`
- Modify: `server/aggregate.js`

- [ ] **Step 1: Write position tests first**

Test these mappings and evidence rules:

| Raw value | Primary | Secondary |
| --- | --- | --- |
| `PG` | `PG` | `NULL` |
| `G` | `PG` | `SG` |
| `G-F` | `SG` | `SF` |
| `F-G` | `SF` | `SG` |
| `SF` | `SF` | `NULL` |
| `F` | `SF` | `PF` |
| `F-C` | `PF` | `C` |
| `PF` | `PF` | `NULL` |
| `C-F` | `C` | `PF` |
| `C` | `C` | `NULL` |
| empty or unknown | `NULL` | `NULL` |

Also assert that official roster evidence wins at confidence `1.0`, reviewed override at `0.95`, Flashscore profile or roster at `0.90`, and unresolved at `0.0`. A lower-ranked new observation must not overwrite higher-ranked current evidence. A newer observation of the same rank may replace an older observation.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/positions.test.js test/flashscore.test.js
```

Expected: new tests fail and the existing Flashscore expectation still exposes `SF`.

- [ ] **Step 2: Add the reviewed position override file**

Create:

```json
{
  "version": 1,
  "players": []
}
```

Each populated entry must include `canonicalPlayerId`, `season`, `primaryPosition`, `secondaryPosition`, `sourceUrl`, `retrievedAt`, and `reviewerNote`. Reject overrides without a source URL or review note.

- [ ] **Step 3: Implement the resolver**

Export exactly:

```js
module.exports = {
  POSITION_CONFIDENCE,
  mapBasketballPosition,
  loadPositionOverrides,
  resolvePosition,
};
```

Return explicit nulls for unresolved positions. Keep raw labels in the provider observation; store only mapped five-position values in `player_positions` and `player_game_lines`.

- [ ] **Step 4: Remove every automatic SF fallback**

- Delete `FALLBACK_POS` from `server/providers/api-nba.js`; `normGameStats` must return `pos: nbaPos(line.pos)`.
- Change `server/providers/flashscore.js` from `pos: 'SF'` to `pos: null` unless the captured row contains actual position evidence.
- Change historical validation so `line.pos` may be `null` or one of the five known basketball positions.
- Change `mostCommon` in `server/aggregate.js` to ignore `null`; if no real position exists, return `null`.

Do not modify the legacy `players.pos NOT NULL` column yet; Task 10 bridges canonical null to `UN` during read-model rebuild.

- [ ] **Step 5: Verify there is no fallback left**

Run:

```sh
rg -n "FALLBACK_POS|pos:\s*'SF'|pos:\s*\"SF\"" server test
node --disable-warning=ExperimentalWarning --test test/positions.test.js test/flashscore.test.js test/aggregate.test.js test/history-import.test.js
npm test
```

Expected: the search returns no fabricated fallback; all position and regression tests pass.

Checkpoint label: `fix: preserve unknown basketball positions`

---

### Task 6: Validate and promote a normalized batch atomically

**Files:**

- Create: `server/promote-nba-batch.js`
- Create: `test/promote-nba-batch.test.js`

- [ ] **Step 1: Write hard-failure, warning, and rollback tests**

Test one valid batch and these exact failure modes:

- duplicate provider or canonical game alias;
- duplicate `(game, player)` line;
- unresolved team or player reference that cannot be assigned a safe canonical record;
- final game without both teams and both scores;
- player line for a team outside the game;
- negative or non-finite counts;
- final team player PTS sum different from the team score;
- malformed provider payload;
- injected aggregate rebuild exception.

After each hard failure, query every canonical table and confirm no partial data from that batch exists. Confirm the import run ends `failed` with a sanitized error summary.

Warnings must publish the batch and appear in the run summary for:

- provider PTS disagrees with `2 × (FGM − 3PM) + 3 × 3PM + FTM`;
- unresolved position;
- missing birth date;
- changed final score;
- corrected player line;
- stale, postponed, or moved fixture.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/promote-nba-batch.test.js
```

Expected: fail because promotion is not implemented.

- [ ] **Step 2: Implement pre-transaction validation**

Export exactly:

```js
module.exports = {
  validateNbaBatch,
  promoteNbaBatch,
};
```

`validateNbaBatch` returns `{batch, resolved, warnings, counters}` without writing canonical rows. Use provider `points` for score reconciliation and allow a difference only when the provider marks a team-total or non-player scoring row that is explicitly represented in the normalized batch. Otherwise, mismatch is a hard failure.

- [ ] **Step 3: Implement one atomic promotion**

Within one SQLite transaction:

1. insert new canonical teams and players;
2. insert aliases without rebinding existing aliases;
3. upsert games and their selected provider;
4. upsert latest `game_sources` and append new payload hashes to observations;
5. replace canonical player lines only for games in this validated batch;
6. upsert stronger/newer position evidence;
7. rebuild the basketball compatibility read model;
8. mark the run `succeeded` or `fallback` with counts and warnings.

If any step throws, roll back the data transaction, then update only the run record to `failed` in a separate transaction. A dry run performs validation and reports counters but does not insert aliases, games, lines, positions, or observations.

- [ ] **Step 4: Prove idempotency and correction history**

Promote the same fixture twice. The second result must report zero canonical changes and add no duplicate observation. Then change one final player line and payload hash; the next promotion must update the line, retain both observation hashes, and emit a correction warning.

- [ ] **Step 5: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/promote-nba-batch.test.js
npm test
```

Expected: atomicity, idempotency, and correction tests pass.

Checkpoint label: `feat: atomically promote canonical NBA batches`

---

### Task 7: Build the incremental API-NBA daily adapter

**Files:**

- Create: `server/providers/api-nba-daily.js`
- Create: `test/api-nba-daily.test.js`
- Modify: `test/fixtures/api-nba-daily-fixtures.json`
- Modify: `test/fixtures/api-nba-daily-player-stats.json`

- [ ] **Step 1: Write adapter tests against saved fixtures**

Verify:

1. `probeApiNba` performs one small authenticated request and returns a structured capability result without echoing the key.
2. `fetchApiNbaBatch` normalizes scheduled, live, final, postponed, and cancelled statuses.
3. Home and away order, UTC start time, scores, stable provider IDs, source URL, and raw payload are preserved.
4. Player stats are requested only for final games that are new, changed, inside the correction window, or explicitly selected with `--date`.
5. Unchanged final games with an identical payload hash are skipped.
6. Provider PTS is retained even when components disagree.
7. Missing positions remain null.
8. An invalid key, quota response, timeout, or malformed response fails the adapter without returning a partial batch.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/api-nba-daily.test.js
```

Expected: fail because the adapter is absent.

- [ ] **Step 2: Implement the API adapter**

Export exactly:

```js
module.exports = {
  probeApiNba,
  fetchApiNbaBatch,
};
```

Use the existing provider HTTP client for request budgeting and caching. Default the correction window to the requested date plus the previous seven calendar days. Fetch the season fixture list, compare provider game state with `game_sources`, and fetch player statistics only where required. Normalize the NBA season input `2026` to stored label `2026/27`.

- [ ] **Step 3: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/api-nba-daily.test.js test/http.test.js
npm test
```

Expected: the adapter stays within fixture-defined request counts and all tests pass.

Checkpoint label: `feat: add incremental API-NBA daily adapter`

---

### Task 8: Build the Flashscore capture adapter and prove fallback readiness

**Files:**

- Create: `server/providers/flashscore-daily.js`
- Create: `test/flashscore-daily.test.js`
- Modify: `test/fixtures/flashscore-daily-capture.json`
- Modify: `docs/providers/flashscore-daily-contract.md`

- [ ] **Step 1: Write capture-parser tests**

Verify that `parseFlashscoreCapture`:

- accepts the documented sanitized capture format;
- preserves stable team, game, and player IDs plus source URLs;
- normalizes fixtures and final results into `NormalizedNbaBatch`;
- parses complete player rows, explicit zero values, minutes, provider PTS, and raw position evidence;
- leaves positions null when profiles or rosters provide no evidence;
- rejects missing IDs, partial player tables, duplicate players, unknown teams, missing final scores, or a capture for a different league/season;
- never reads cookies, browser profile data, or credentials from the capture.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/flashscore-daily.test.js test/flashscore.test.js
```

Expected: fail because the daily adapter is absent.

- [ ] **Step 2: Implement the adapter around the feasibility result**

Export exactly:

```js
module.exports = {
  parseFlashscoreCapture,
  readFlashscoreCapture,
};
```

`readFlashscoreCapture({captureFile, season, requestedDate})` reads one sanitized JSON artifact, validates its captured-at timestamp and scope, and returns a complete batch or throws. It must never treat the older 257-game snapshot as proof that today's capture succeeded.

If Task 1 proved unattended capture feasible, document the separate permitted capture command that writes the sanitized file atomically. If it did not, require `PSL_FLASHSCORE_CAPTURE` or `--flashscore-capture`; a missing fresh capture must fail with `Flashscore fallback requires a fresh manual capture`.

- [ ] **Step 3: Convert the existing 2026/27 snapshot through the same parser**

Add a conversion path for `data/flashscore-nba-2026-27.json` that emits the normalized contract for backfill only. Remove every legacy `pos: 'SF'` value unless independent position evidence exists. Assert the converted snapshot contains 30 teams and 257 games before promotion; if the source file changes, require an explicit reviewed fixture update rather than silently accepting a different scope.

- [ ] **Step 4: Verify and checkpoint**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/flashscore-daily.test.js test/flashscore.test.js
npm test
```

Expected: parser, incomplete-capture refusal, and legacy conversion tests pass.

Checkpoint label: `feat: add auditable Flashscore daily adapter`

---

### Task 9: Add the daily CLI with automatic source selection and clean fallback

**Files:**

- Create: `server/import-nba-daily.js`
- Create: `test/import-nba-daily.test.js`
- Modify: `package.json`
- Modify: `.env.example`

- [ ] **Step 1: Write argument and fallback integration tests**

Test these command scenarios with injected adapters and a temporary database:

1. `auto` plus a valid key and successful probe uses API-NBA once.
2. `auto` with no key uses Flashscore without calling API-NBA.
3. An invalid key, exhausted quota, transport error, malformed response, or validation failure ends the API run as `failed`, discards its batch, starts a linked Flashscore run, and promotes only the fallback batch.
4. Failed primary and failed fallback preserve the last committed games and lines.
5. `--source api-nba` never falls back automatically.
6. `--source flashscore-web` never calls API-NBA.
7. `--dry-run` writes no canonical data.
8. `--date YYYY-MM-DD` reconciles one date and rejects an invalid date.
9. `--positions-only` updates position evidence without replacing game lines.
10. The structured summary contains selected provider, fallback state, counts, unresolved identities, warnings, and exit status, but no secrets.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/import-nba-daily.test.js
```

Expected: fail because the CLI is absent.

- [ ] **Step 2: Implement argument parsing and source selection**

Export exactly:

```js
module.exports = {
  parseDailyArgs,
  selectDailySource,
  runDailyImport,
  main,
};
```

Supported flags are exactly:

```text
--dry-run
--source auto|api-nba|flashscore-web
--season 2026
--date YYYY-MM-DD
--positions-only
--flashscore-capture /absolute/path/to/capture.json
```

Load `.env`, default season from the current NBA season rule, normalize `2026` to `2026/27`, and emit one JSON summary to stdout. Send human-readable diagnostics to stderr. Exit `0` only for a successful validation/promotion, `1` for provider/import failure, and `2` for invalid arguments or configuration.

- [ ] **Step 3: Add scripts and environment defaults**

Add to `package.json`:

```json
"import-nba-daily": "node --disable-warning=ExperimentalWarning server/import-nba-daily.js",
"backfill-nba-canonical": "node --disable-warning=ExperimentalWarning server/backfill-nba-canonical.js",
"rebuild-basketball-history": "node --disable-warning=ExperimentalWarning server/rebuild-basketball-history.js"
```

Update `.env.example` to use:

```dotenv
PSL_BASKETBALL_SOURCE=auto
PSL_BASKETBALL_LEAGUE=standard
PSL_BASKETBALL_SEASON=2026
PSL_FLASHSCORE_CAPTURE=
```

Explain that no API key selects the Flashscore path, and that the path may require a fresh manual capture when unattended access is unavailable.

- [ ] **Step 4: Verify primary/fallback isolation**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/import-nba-daily.test.js
npm test
```

Expected: every source-selection branch passes and no failed API batch reaches canonical tables.

Checkpoint label: `feat: add safe daily NBA import command`

---

### Task 10: Normalize existing NBA history and rebuild the compatibility view

**Files:**

- Create: `server/backfill-nba-canonical.js`
- Create: `server/rebuild-basketball-history.js`
- Create: `test/backfill-nba-canonical.test.js`
- Modify: `server/db.js`
- Modify: `server/history.js`
- Modify: `server/aggregate.js`
- Modify: `server/dataset.js`
- Modify: `server/index.js`
- Modify: `public/index.html`

- [ ] **Step 1: Write backfill tests against copied historical snapshots**

Using a temporary copy of the current database, verify:

- basketball historical IDs 1–7 and 49 still exist after backfill;
- hoopR seasons 2019/20 through 2025/26 and Flashscore 2026/27 become canonical games and player lines;
- provider game/player/team IDs become aliases;
- duplicate cross-provider identities remain separate when the safe resolver cannot prove a match;
- legacy `SF` placeholders are discarded, while sourced positions survive;
- rerunning the backfill produces zero canonical changes;
- the original `historical_datasets` rows remain queryable and are not deleted;
- canonical coverage by season equals each source snapshot's match count, including 257 Flashscore games for 2026/27.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/backfill-nba-canonical.test.js
```

Expected: fail because the backfill is absent.

- [ ] **Step 2: Implement the snapshot adapter and backfill command**

Export exactly from `server/backfill-nba-canonical.js`:

```js
module.exports = {
  batchFromHistoricalSnapshot,
  backfillNbaHistory,
  main,
};
```

Read basketball historical snapshots in ascending season and dataset-ID order. Use one import run per snapshot so a bad season rolls back independently. Backfill must accept `--dry-run`, `--dataset-id`, and `--db`; the default database remains `data/app.db`. Never alter or delete the source snapshot.

- [ ] **Step 3: Build canonical-to-legacy read models**

Export exactly from `server/rebuild-basketball-history.js`:

```js
module.exports = {
  buildCanonicalSeasonDataset,
  rebuildCurrentBasketballDataset,
  main,
};
```

For the current season, derive `teams`, `players`, and opponent splits from final canonical games, then call the existing atomic `replaceSport`. Bridge a canonical null position to legacy `UN`, not `SF`. Keep provider PTS totals and counts unchanged.

For `/api/history` and `/api/history/compare`, return a canonical season dataset when canonical coverage is complete for the requested basketball snapshot. Fall back to the preserved snapshot only when canonical coverage is unavailable, and convert known legacy placeholder positions to `UN` on that fallback response. Football history behavior stays unchanged.

- [ ] **Step 4: Make unknown positions usable without pretending they are a role**

In `public/index.html`:

- keep `BB_POS = ['PG','SG','SF','PF','C']` so `UN` never appears as a position filter;
- set `BBR = [...BB_POS, 'UN']` so general basketball metrics still render for unknown-position players;
- add `UN: 'Position unknown'` to `ROLE_NAME`;
- render the position cell and profile label as `—` when `p.pos === 'UN'`;
- exclude `UN` players from same-position percentile pools and label the unavailable percentile clearly;
- keep general all-player basketball percentiles and game statistics available.

Add an API/dashboard regression test covering Shai Gilgeous-Alexander with age, PPG, 3PM/G, TS%, and an unknown or sourced position independently. Position absence must never erase non-position metrics.

- [ ] **Step 5: Run a dry backfill and compare counts**

Run against a temporary database copy first:

```sh
npm run backfill-nba-canonical -- --dry-run
node --disable-warning=ExperimentalWarning --test test/backfill-nba-canonical.test.js test/history-db.test.js test/api.test.js test/golden.test.js
npm test
```

Expected: season and match counts reconcile, IDs 1–7 and 49 remain available, no false SF fallback appears, and all tests pass.

- [ ] **Step 6: Back up and backfill the real database**

Run the real command only after the dry-run report is reviewed:

```sh
npm run backfill-nba-canonical
npm run rebuild-basketball-history
```

Expected: the migration runner creates a timestamped backup before schema changes; the commands print per-season counts and zero unresolved hard errors. Repeat both commands and confirm zero canonical changes on the second run.

Checkpoint label: `feat: normalize NBA history into canonical games`

---

### Task 11: Create the daily import skill, schedule it, document operations, and verify Milestone A

**Files:**

- Create: `/Users/olaniyi.oladokun/.codex/skills/nba-26-27-daily-import/SKILL.md`
- Create: `/Users/olaniyi.oladokun/.codex/skills/nba-26-27-daily-import/scripts/run_daily.sh`
- Create: `/Users/olaniyi.oladokun/.codex/skills/nba-26-27-daily-import/agents/openai.yaml`
- Modify: `README.md`

- [ ] **Step 1: Create the reusable skill with the skill-creator workflow**

Before editing the skill, read and follow `/Users/olaniyi.oladokun/.codex/skills/.system/skill-creator/SKILL.md`. The project command remains the only import implementation. The skill must:

1. confirm `/Users/olaniyi.oladokun/player-stat-app/package.json` names `player-stat-lab`;
2. change to the project directory;
3. run `npm run import-nba-daily -- --source auto --season 2026` once;
4. parse the JSON summary;
5. report selected provider, fallback state, fixture/final counts, canonical changes, unresolved identities, warnings, and failure reason;
6. make at most one primary attempt and one fallback attempt through the command's own logic;
7. never print `.env`, keys, cookies, or authorization headers;
8. never delete, restore, or rewrite the database after a failure.

The shell wrapper must use `set -euo pipefail`, an absolute project path, and `exec npm run import-nba-daily -- --source auto --season 2026`. It must contain no provider-specific parsing or database logic.

Initialize the skill without example placeholders:

```sh
/Users/olaniyi.oladokun/.codex/skills/.system/skill-creator/scripts/init_skill.py nba-26-27-daily-import --path /Users/olaniyi.oladokun/.codex/skills --resources scripts
```

Keep normal automatic discovery enabled. Give `agents/openai.yaml` a concise display name, description, and default prompt consistent with the daily import workflow.

- [ ] **Step 2: Validate the skill**

Run:

```sh
/Users/olaniyi.oladokun/.codex/skills/.system/skill-creator/scripts/quick_validate.py /Users/olaniyi.oladokun/.codex/skills/nba-26-27-daily-import
```

Then invoke the skill once with the import command in `--dry-run` mode. Confirm the summary is useful and contains no secrets.

- [ ] **Step 3: Create the 08:00 Africa/Lagos automation**

Use the Codex automation action, not a hand-written cron entry. Create one daily automation named `NBA 26/27 daily import` scheduled for `08:00` in `Africa/Lagos`. Its prompt must invoke the `nba-26-27-daily-import` skill and report only meaningful success, fallback, failure, or required-user-action outcomes.

If the Flashscore feasibility gate is `manual-required`, the automation must state that a fresh capture is required when no API-NBA key is configured; it must not report a successful import from stale data.

- [ ] **Step 4: Document the operator workflow**

Update `README.md` with:

- setup for `.env` and `PSL_BASKETBALL_SOURCE=auto`;
- API-NBA selection when a key is configured;
- permitted Flashscore capture requirements;
- manual daily, date-reconciliation, positions-only, dry-run, backfill, and rebuild commands;
- import-run and data-health queries;
- backup location and non-destructive recovery steps;
- UTC storage and Africa/Lagos schedule behavior;
- the statement that Milestone A provides research data, not betting guarantees or automated wagering.

- [ ] **Step 5: Run the complete verification matrix**

Run:

```sh
npm test
npm run import-nba-daily -- --source auto --season 2026 --dry-run
npm run backfill-nba-canonical -- --dry-run
```

Then verify with read-only database queries:

- repeating the same import reports zero canonical changes;
- a forced API failure followed by the saved Flashscore fixture creates two linked runs and no partial API records;
- scheduled, final, postponed, and cancelled games are queryable;
- every final line links to canonical player, team, and game rows;
- team PTS sums reconcile to final team scores;
- payload hashes, corrections, fallback state, unresolved identities, and warnings are queryable;
- every displayed basketball position is sourced/reviewed or rendered `—`;
- Shai Gilgeous-Alexander and other unknown-position players retain age and all general basketball metrics;
- the dashboard loads on `http://localhost:3000`, `/api/status` returns 200, and all historical datasets remain accessible;
- the 08:00 automation uses the same tested project command.

- [ ] **Step 6: Record the final checkpoint**

Save the test output, dry-run summary, database row-count comparison, automation identifier, and any unresolved identity review list in the Milestone A handoff note.

Checkpoint label: `feat: complete milestone A data foundation`

---

## Plan self-review

### Design coverage

| Approved design requirement | Implementation task |
| --- | --- |
| Pre-build API-NBA and Flashscore feasibility gate | Task 1 |
| Canonical team, player, and game identity | Tasks 2–4 |
| Additive migrations, backup, audit observations | Tasks 2–3 |
| Explicit unknown position and no SF fallback | Tasks 5 and 10 |
| Atomic validation, rollback, corrections, PTS authority | Task 6 |
| Incremental API-NBA fixtures and player lines | Task 7 |
| Permitted Flashscore fallback and legacy conversion | Task 8 |
| Automatic provider selection and isolated fallback runs | Task 9 |
| hoopR 2019/20–2025/26 and Flashscore 2026/27 normalization | Task 10 |
| Existing dashboard and historical snapshots preserved | Task 10 |
| Daily skill and 08:00 Africa/Lagos automation | Task 11 |
| Predictions, odds, and wagering excluded | Global constraints |

### Execution gates

Do not proceed past these gates when they fail:

1. Task 1: if Flashscore cannot operate unattended, mark it manual-required and preserve honest failure reporting.
2. Task 2: if the backup or additive migration test fails, do not touch `data/app.db`.
3. Task 6: if rollback or idempotency fails, do not connect a live provider.
4. Task 10: if historical counts do not reconcile, keep the current historical read path and investigate before rebuilding.
5. Task 11: do not enable the schedule until a dry daily run and full test suite pass.

### Completion definition

Milestone A is complete only after every checkbox is satisfied, all automated tests pass, the live dry run is clean, the historical count reconciliation is recorded, the existing dashboard works, and the daily automation is enabled with truthful fallback behavior.

## Execution record

The inline implementation completed Tasks 1–9 and the canonical 2026/27 portion of Tasks 10–11. The following
conditions are intentionally recorded rather than hidden:

- Flashscore unattended capture is `manual-required` until a permitted workflow can produce a fresh sanitized capture;
  the fallback parser, isolation, and honest failure path are operational.
- The existing hoopR historical snapshots in `data/app.db` contain aggregate datasets without raw `matches` arrays.
  Their source rows remain preserved and the backfill reports them as skipped; re-importing the original hoopR releases
  is required before canonical 2019/20–2025/26 game rows can be created.
- The 2026/27 Flashscore snapshot is fully canonicalized: 257 games, 5,750 player-game lines, no fabricated `SF`, and
  idempotent repeat import.
