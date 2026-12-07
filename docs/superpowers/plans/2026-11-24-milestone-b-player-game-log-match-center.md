# Milestone B Player Game Log and Match Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add NBA/basketball canonical player game logs, team fixture context, and Match Center views without changing the existing aggregate dashboard payload.

**Architecture:** Add a read-only `server/research-queries.js` boundary over canonical SQLite tables, expose two validated JSON GET routes, and fetch detail data on demand from the existing single-page dashboard. Add only additive lookup indexes; football remains summary-only until it has canonical match coverage.

**Tech Stack:** Node.js 22.13+, `node:sqlite`, built-in `fetch`, Node's built-in test runner, the existing HTTP server, and the existing vanilla HTML/CSS/JavaScript dashboard.

## Global Constraints

- Preserve the existing `/api/dataset` response shape and all aggregate/historical tables.
- Use canonical NBA tables as the only source for new game-level views; never synthesize match rows from aggregate snapshots.
- Keep football behavior unchanged in this slice.
- Keep provider-reported points authoritative and preserve explicit zeroes; never infer missing components.
- Render canonical `NULL` positions as `—`; never reintroduce the basketball `SF` fallback.
- Store and compare timestamps in UTC; use an injected `now` in query tests.
- Return only read data, source URLs, and selected-provider metadata; never return raw payloads, credentials, cookies, or headers.
- Use parameterized SQL for every route value and enforce strict integer validation for pagination.
- Add tests before production code for each behavior change and run focused tests before the full suite.
- The workspace is not a Git repository. Do not initialize Git or create commits; record verification output instead.

## File map

### Create

- `server/migrations/002-research-view-indexes.sql` — canonical lookup indexes.
- `server/research-queries.js` — player-log, schedule, and Match Center reads.
- `test/research-queries.test.js` — query contracts and edge cases.

### Modify

- `server/index.js` — two validated read-only API routes.
- `public/index.html` — basketball profile detail sections and Match Center.
- `test/migrations.test.js` — migration 2 assertions.
- `test/api.test.js` — route and page-contract tests.
- `README.md` — API and NBA-only detail coverage documentation.
- `docs/superpowers/handoffs/2026-11-24-milestone-a-handoff.md` — verification record.

---

### Task 1: Add canonical research indexes and query module

**Files:**

- Create: `server/migrations/002-research-view-indexes.sql`
- Create: `server/research-queries.js`
- Create: `test/research-queries.test.js`
- Modify: `test/migrations.test.js`

**Interfaces:**

- `getPlayerGameLog(db, {playerId, season, limit, offset, now})`
- `getGameCenter(db, {gameId})`

- [x] **Step 1: Write failing migration and query tests**

Extend `test/migrations.test.js` to assert that migrations 1 and 2 apply once, reapplication is idempotent, and these indexes
exist: `player_game_lines_player_idx`, `games_team_schedule_idx`, and `games_away_schedule_idx`. Update every existing
schema-migration count assertion from the current single-migration expectation to two applied records; do not leave a
literal `1` as the expected applied-migration count.

Create `test/research-queries.test.js` with canonical rows inserted through `promoteNbaBatch`. The first test must assert a
newest-first paginated log. Make `promoteCanonicalFixture` pass a deterministic `idFactory` (or return the IDs resolved by
promotion) so the test never assumes randomly generated canonical UUIDs:

```js
test('returns newest-first player rows with team and opponent context', () => {
  const db = openDb(':memory:');
  const fixture = promoteCanonicalFixture(db, {idFactory: deterministicIdFactory});
  const result = getPlayerGameLog(db, {
    playerId: fixture.playerId, season: '2026/27', limit: 1, offset: 0,
    now: '2026-11-24T12:00:00.000Z',
  });
  assert.equal(result.pagination.total, 2);
  assert.equal(result.games[0].gameId, fixture.newerGameId);
  assert.equal(result.games[0].team.name, 'Home Team');
  assert.equal(result.games[0].opponent.name, 'Away Team');
  assert.equal(result.games[0].result, 'W');
  assert.equal(result.recentForm[0].gameId, fixture.newerGameId);
  db.close();
});
```

Add tests for traded-player line context, explicit zero counts, null line positions filled from `player_positions`, previous
and upcoming five-row limits, live fixtures whose scheduled time is earlier than `now`, ties, unfinished scores, unknown
players, known players without requested-season coverage, Match Center grouping/order, source URLs, and invalid line-team
exclusion with `dataQuality.excludedPlayerLines === 1`. For the invalid-team case, insert the deliberately corrupt line in
an in-memory fixture with `PRAGMA foreign_keys = OFF`, then restore foreign keys before executing the read; the production
schema must retain its foreign key.

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/research-queries.test.js test/migrations.test.js
```

Expected: failure because the migration and query module are absent.

- [x] **Step 2: Add the additive index migration**

Create `server/migrations/002-research-view-indexes.sql`:

```sql
CREATE INDEX IF NOT EXISTS player_game_lines_player_idx
  ON player_game_lines (player_id, game_id);
CREATE INDEX IF NOT EXISTS games_team_schedule_idx
  ON games (home_team_id, season, scheduled_at);
CREATE INDEX IF NOT EXISTS games_away_schedule_idx
  ON games (away_team_id, season, scheduled_at);
```

Do not alter or drop existing schema. The current migration runner backs up the on-disk database before applying it.

- [x] **Step 3: Implement query formatting and `getPlayerGameLog`**

In `server/research-queries.js`, use these exact count and result rules:

```js
const COUNT_KEYS = ['gp','min','fga','fgm','tpa','tpm','fta','ftm','reb','ast','stl','blk','tov'];
function parseCounts(json) {
  const value = JSON.parse(json);
  return Object.fromEntries(COUNT_KEYS.map(key => [key, value[key] ?? null]));
}
function resultFor(teamScore, opponentScore) {
  if (teamScore === null || opponentScore === null) return null;
  if (teamScore === opponentScore) return 'T';
  return teamScore > opponentScore ? 'W' : 'L';
}
```

Join canonical players, teams, games, lines, and season positions. Use `COALESCE(l.position, pp.primary_position)` and
`COALESCE(l.source_url, selected_game_source.source_url)`. Read `basketball.season` and `basketball.syncedAt` from `meta`.
Count all appearances before pagination, order rows by `g.scheduled_at DESC, g.id DESC`, and derive team/opponent context from
the line's actual team so traded players are represented correctly. Build `recentForm` from the full unpaginated set, taking
five rows, and return `syncedAt`, coverage, pagination, rows, form, and schedule in the approved response shape.

For schedule rows, emit `homeTeam: {id, name}` and `awayTeam: {id, name}` (or `null` only when the referenced team is absent),
along with game ID, scheduled time, status, and nullable scores. For all points/minutes ordering, use an explicit SQLite-safe
nulls-last expression (`CASE WHEN value IS NULL THEN 1 ELSE 0 END, value DESC`) rather than relying on dialect-specific syntax.

Schedule rules are deterministic: use the newest appearance line's team as context; `previous` is the five latest `final`
games for that team at or before injected `now`; `upcoming` is the five nearest `live` games plus `scheduled`, `postponed`, or
`cancelled` games with `scheduled_at >= now`. No appearance means empty schedules. An existing player without canonical rows
for the requested season returns `coverage.available: false` and empty arrays; an unknown player returns `{notFound: true}`.

- [x] **Step 4: Implement `getGameCenter`**

Read one game with home/away teams, all distinct non-null source URLs, selected provider, scores, and status. Join player lines
to canonical names and season positions. Order lines by points descending with nulls last, then minutes descending with nulls
last (using the same explicit `CASE` nulls-last ordering). Include a line only when its `team_id` matches home or away;
otherwise exclude it and increment
`dataQuality.excludedPlayerLines`. Return empty player arrays for scheduled/live/postponed/cancelled games without lines and
never expose raw payload JSON.

- [x] **Step 5: Verify Task 1**

Run:

```sh
node --disable-warning=ExperimentalWarning --test test/research-queries.test.js test/migrations.test.js
npm test
```

Expected: all new query/index tests and the existing suite pass.

---

### Task 2: Add validated read-only HTTP routes

**Files:** `server/index.js`, `test/api.test.js`

- [x] **Step 1: Write failing route tests**

Add a canonical NBA fixture to `test/api.test.js` and test inside the existing `withServer(setup, async base => { ... })`
callback so the `base` URL is in scope:

```js
const res = await fetch(`${base}/api/players/player-home/games?season=2026/27&limit=1&offset=0`);
assert.equal(res.status, 200);
assert.equal(res.headers.get('cache-control'), 'no-store');
const body = await res.json();
assert.equal(body.games.length, 1);
assert.equal(body.pagination.limit, 1);
```

Also test default season, invalid season/limit/offset as 400, unknown player/game as 404, known player without coverage as
200 with `coverage.available === false`, Match Center shape, and unchanged `/api/dataset` responses. Confirm the focused API
test fails before route code exists.

- [x] **Step 2: Implement strict route parsing**

Add parameterized path handling and these validation rules:

```js
function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._~-]+$/.test(value);
}
function parsePage(url) {
  const season = url.searchParams.get('season');
  const limitText = url.searchParams.get('limit') ?? '50';
  const offsetText = url.searchParams.get('offset') ?? '0';
  if (season !== null && !/^\d{4}\/\d{2}$/.test(season)) throw new Error('season must be YYYY/YY');
  if (!/^\d+$/.test(limitText) || !/^\d+$/.test(offsetText)) throw new Error('limit and offset must be integers');
  const limit = Number(limitText), offset = Number(offsetText);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be between 1 and 100');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new Error('offset must be between 0 and 10000');
  return {season, limit, offset};
}
```

Add `GET /api/players/:playerId/games` and `GET /api/games/:gameId` before the history routes. Use the existing JSON error
shape and method guard. Pass `now: new Date().toISOString()` to the player query and map `{notFound: true}` to 404.

- [x] **Step 3: Verify Task 2**

Run `node --disable-warning=ExperimentalWarning --test test/api.test.js` and then `npm test`. Existing routes must remain
unchanged and both new routes must emit `cache-control: no-store`.

---

### Task 3: Add the basketball profile game log and Match Center UI

**Files:** `public/index.html`, `test/api.test.js`

- [x] **Step 1: Write failing page-contract tests**

Require the page HTML to contain `id="player-recent-form"`, `id="player-game-log"`, `id="player-team-schedule"`,
`data-tab="match"`, `id="view-match"`, `loadPlayerGameLog`, and `loadGameCenter`. Do not use the already-existing generic
`Position unknown` string as the red assertion; verify missing-position rendering through a new detail hook or the focused
renderer behavior instead. Confirm the new-hook assertions fail before UI code.

- [x] **Step 2: Add markup and state**

Add a Match Center tab and section while preserving existing tab IDs. Add profile containers for recent form, game log, and
team schedule. Extend state with:

```js
detail: {playerId: null, season: null, data: null, loading: false, error: null},
match: {gameId: null, fromPlayerId: null, data: null, loading: false, error: null},
detailCache: new Map(),
detailRequestToken: 0,
```

Only basketball profiles call the new endpoints. Football profiles keep their current summary and show a short canonical
detail-unavailable note.

- [x] **Step 3: Add async loaders with stale-response protection**

Implement `loadPlayerGameLog(playerId, season, {force = false} = {})` and `loadGameCenter(gameId, fromPlayerId = null)`.
Use a cache key containing player/game identity, season, and basketball `syncedAt`; increment a request token and abort the
previous request where supported. Ignore late responses whose token is stale. Render loading immediately, preserve the
existing synchronous summary, and render retryable errors. Match Center back restores the player context without a reload.

- [x] **Step 4: Add detail renderers and event delegation**

Implement `renderRecentForm`, `renderPlayerGameLog`, `renderTeamSchedule`, `renderMatchCenter`, and `renderDetailError`.
Show date/opponent/result/points/minutes in form cards; date/opponent/result/minutes/points/3PM/rebounds/assists/rating in
the compact log; previous/upcoming fixture status and scores; grouped Match Center tables. Use `data-open-game`,
`data-back-player`, and retry data attributes with the existing event delegation. Render `—` for unknown/missing values and
`0` for explicit zeroes. Non-final games show fixture status without invented player stats.

- [x] **Step 5: Verify Task 3**

Run `node --disable-warning=ExperimentalWarning --test test/api.test.js` and `npm test`. Manually open the Shai profile at
`http://localhost:3000`, confirm newest-first dated rows, open Match Center, and return without a full-page reload.

---

### Task 4: Document and verify the live read surface

**Files:** `README.md`, `docs/superpowers/handoffs/2026-11-24-milestone-a-handoff.md`

- [x] **Step 1: Document the routes and scope**

Add:

```text
GET /api/players/<canonical-player-id>/games?season=2026/27&limit=50&offset=0
GET /api/games/<canonical-game-id>
```

Document that these are NBA/basketball-only canonical reads, preserve provider points and source URLs, return unavailable
coverage for aggregate-only historical snapshots, and leave football profiles summary-only.

- [x] **Step 2: Run final verification**

Run:

```sh
npm test
node --check server/research-queries.js
node --check server/index.js
curl -fsS -o /dev/null -w 'root %{http_code}\n' http://localhost:3000/
curl -fsS -o /dev/null -w 'status %{http_code}\n' http://localhost:3000/api/status
curl -fsS -o /dev/null -w 'dataset %{http_code}\n' 'http://localhost:3000/api/dataset?sport=basketball'
```

Use read-only queries/endpoints to verify Shai's dated rows and provider points, stronger position evidence, scheduled games
with null scores/no player lines, Match Center score reconciliation, excluded invalid lines, unchanged football/history data,
one migration-2 record, and all three indexes. In addition to the smoke checks above, resolve one canonical Shai player ID and
one canonical game ID from `data/app.db` with a read-only Node/SQLite query, then call both new routes explicitly:

```sh
PLAYER_ID="$(node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync('data/app.db',{readOnly:true}); console.log(db.prepare(\"SELECT id FROM canonical_players WHERE lower(name)=lower('Shai Gilgeous-Alexander') LIMIT 1\").get()?.id || '')")"
GAME_ID="$(node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync('data/app.db',{readOnly:true}); console.log(db.prepare(\"SELECT id FROM games WHERE season='2026/27' ORDER BY scheduled_at DESC, id DESC LIMIT 1\").get()?.id || '')")"
curl -fsS "http://localhost:3000/api/players/${PLAYER_ID}/games?season=2026%2F27&limit=5&offset=0" >/dev/null
curl -fsS "http://localhost:3000/api/games/${GAME_ID}" >/dev/null
```

- [x] **Step 3: Record handoff**

Append the actual final test count (read from the completed test run, not copied from an earlier handoff), route statuses,
migration version, NBA detail coverage, and aggregate-only historical seasons to the handoff. Do not claim football game-log
or unavailable raw-match coverage.

## Plan self-review

### Spec coverage

| Requirement | Task |
| --- | --- |
| NBA canonical game log and recent form | Task 1 and Task 3 |
| Traded-player context and team fixtures | Task 1 and Task 3 |
| Match Center grouped box scores | Tasks 1–3 |
| Additive indexes and read-only API | Tasks 1–2 |
| Stale-response protection and missing values | Task 3 |
| Existing dashboard/history preservation | Tasks 2–4 |
| Documentation and live verification | Task 4 |

### Placeholder and ambiguity scan

- No `TBD`, `TODO`, or unspecified provider behavior remains.
- Public functions, routes, fields, statuses, pagination bounds, and error statuses are defined.
- Football scope is explicitly summary-only; aggregate-only historical snapshots never produce synthetic rows.
- No destructive database action is included.

### Second engineering review corrections

- Query fixtures now require deterministic canonical IDs instead of assuming random UUIDs.
- Migration tests explicitly cover two applied records and idempotent reapplication.
- Corrupt line-team coverage is tested as an intentional read-path fixture without weakening production foreign keys.
- Schedule team object shape, SQLite-safe null ordering, existing HTTP test scope, and direct live-route smoke calls are explicit.
- The handoff must record the actual final test count rather than inheriting a stale count.

### Completion definition

Complete only when migration, query tests, route tests, page-contract tests, full suite, live endpoint checks, and handoff
record all pass. The next Milestone B slice is Data Health and import-run history; predictions remain Milestone C.
