# Milestone B Player Game Log and Match Center Design

**Date:** 24 November 2026  
**Status:** Draft for user review  
**Parent roadmap:** `docs/superpowers/specs/2026-11-24-player-stat-roadmap-milestone-a-design.md`  
**Product priority:** Player-first betting research, with scouting, fantasy, and fan use cases supported secondarily

## Goal

Add canonical, auditable game-level research views without making the existing aggregate dashboard payload heavier. A user
should be able to open a player profile, see every canonical appearance with dated context, inspect recent form and team
fixtures, and open a Match Center containing both teams' player box scores.

The first implementation is NBA/basketball-only because that is the sport with canonical game and player-line coverage.
Football keeps its existing aggregate profile behavior until a football canonical match layer is built.

## Scope

This slice includes:

- canonical read queries for a player's game log, team schedule, and a single game's Match Center;
- two read-only HTTP endpoints for player game logs and Match Center data;
- additive lookup indexes for canonical game-line queries;
- a player-profile game log with pagination and dated recent-form cards;
- previous/next team fixtures in the player profile;
- a top-level Match Center view linked from game-log rows;
- explicit loading, empty, error, and missing-value states;
- server and page regression tests.

This slice does not include predictions, odds, injury modeling, player availability, model training, team forecasts, live
play-by-play, or a redesign of the existing aggregate player table. Data Health and import-run views remain the next
Milestone B slice after this one.

## Current-system constraints

- The existing `/api/dataset?sport=basketball` response remains the lightweight aggregate summary used by the Players,
  Teams, Leaders, Compare, and current profile summary views.
- Canonical tables are the only source for new game-level views: `canonical_players`, `canonical_teams`, `games`,
  `player_game_lines`, `player_positions`, and `game_sources`.
- Historical snapshots that contain aggregate season/opponent data but no raw `matches` array must not be expanded into
  invented game rows. The detail API reports unavailable canonical coverage for those seasons.
- Provider-reported `points` remains authoritative. Components remain independently displayed as captured values; no missing
  component is inferred from points or team totals.
- Canonical `NULL` positions render as `—`; legacy `UN` remains a compatibility representation only.
- Stored timestamps remain UTC. The browser formats dates in the user's locale; operational scheduling remains
  `Africa/Lagos`.
- All endpoints are read-only and must not expose API keys, authorization headers, cookies, or raw provider credentials.

## Architecture

Create `server/research-queries.js` as the read-only boundary between canonical SQLite tables and HTTP routes. It will
return plain serializable objects and will not mutate the database. The HTTP handler in `server/index.js` will validate
route parameters and delegate to this module. The browser will fetch detail data only when a player profile or Match Center
is opened.

The existing aggregate path remains independent:

```text
/api/dataset?sport=basketball  -> legacy aggregate read model -> current summary views

/api/players/:id/games         -> research-queries -> canonical game lines
/api/games/:id                  -> research-queries -> canonical Match Center
```

Add a versioned migration for lookup indexes only. No canonical table or legacy aggregate column is removed or rewritten by
this slice.

## Canonical query contracts

### Player game log (NBA/basketball canonical coverage)

`getPlayerGameLog(db, {playerId, season, limit = 50, offset = 0, now})` returns:

```js
{
  player: {id, name, birthDate},
  season: '2026/27',
  syncedAt: '2026-11-24T19:49:28.453Z',
  coverage: {available: true, games: 17, total: 17},
  pagination: {limit: 50, offset: 0, total: 17, hasMore: false},
  games: [{
    gameId,
    scheduledAt,
    status,
    team: {id, name, score},
    opponent: {id, name, score},
    isHome,
    result,                 // 'W', 'L', 'T', or null for an unfinished game
    started,
    position,               // COALESCE(line position, stronger season evidence) or null
    minutes,
    points,
    counts: {gp, min, fga, fgm, tpa, tpm, fta, ftm, reb, ast, stl, blk, tov},
    rating,
    sourceUrl,
  }],
  recentForm: [{gameId, scheduledAt, opponentName, result, points, minutes, rating}],
  teamSchedule: {
    previous: [{gameId, scheduledAt, status, homeTeam, awayTeam, homeScore, awayScore}],
    upcoming: [{gameId, scheduledAt, status, homeTeam, awayTeam, homeScore, awayScore}],
  },
}
```

Game-log rows are ordered by `scheduled_at DESC, games.id DESC`. `recentForm` is computed from the full, unpaginated
appearance set before pagination, so changing `offset` cannot change the form strip. `now` is injected for deterministic
tests and defaults to the current UTC time at the HTTP boundary.

For a traded player, the profile's team context is the `team_id` on that player's newest canonical game line in the requested
season. `teamSchedule.previous` contains the five latest `final` games for that team at or before `now`; `upcoming` contains
the five nearest `scheduled`, `postponed`, or `cancelled` fixtures with `scheduled_at >= now`, plus any `live` fixture
regardless of its scheduled start time. A game with no score
has `result: null` and `homeScore`/`awayScore: null`. If the player has no appearance in the requested season, both schedule
lists are empty because there is no defensible team context.

When the player ID is unknown, the route returns `404`. When the player exists but no canonical game rows exist for the
requested season, it returns `200` with `coverage.available: false`, `games: []`, `recentForm: []`, and empty schedule lists.

### Match Center

`getGameCenter(db, {gameId})` returns:

```js
{
  game: {
    id,
    scheduledAt,
    status,
    season,
    league,
    selectedSource,
    sourceUrls: [],          // distinct non-null URLs from all game_sources rows
    dataQuality: {excludedPlayerLines: 0},
    home: {id, name, score, players: []},
    away: {id, name, score, players: []},
  }
}
```

Each team player line has `{id, name, started, position, minutes, points, counts, rating, sourceUrl}` using the same
count keys as the game log. Lines are ordered by points descending, then minutes descending, then player name. Scheduled,
postponed, and cancelled games may have empty player arrays; the response never fabricates a box score.

Match Center positions use the same `COALESCE(line position, stronger season evidence)` rule as the player game log.

An unknown game ID returns `404`. A known game with missing scores preserves `null` scores. A line whose `team_id` is not
one of the game's home or away teams is excluded from both team groups and increments `dataQuality.excludedPlayerLines`; it
is never placed in an arbitrary group or allowed to make the request fail.

## HTTP endpoints

Add these GET routes to `server/index.js`:

```text
GET /api/players/:playerId/games?season=2026/27&limit=50&offset=0
GET /api/games/:gameId
```

The player route serves canonical basketball players only and defaults `season` to the live basketball season in the existing
`meta` table. It accepts season labels in
`YYYY/YY` form, `limit` from 1 through 100, and `offset` from 0 through 10,000; values must be strict base-10 integers and
invalid values return `400` with a concise error. IDs must be non-empty URL-safe path tokens and are passed to parameterized
SQL only.

The response content type remains JSON with `cache-control: no-store`, matching current API behavior. No endpoint returns
raw payload JSON by default; source URLs and selected-provider metadata are sufficient for the view and audit trail.

## Database indexes

Add migration `002-research-view-indexes.sql` with:

```sql
CREATE INDEX IF NOT EXISTS player_game_lines_player_idx
  ON player_game_lines (player_id, game_id);

CREATE INDEX IF NOT EXISTS games_team_schedule_idx
  ON games (home_team_id, season, scheduled_at);

CREATE INDEX IF NOT EXISTS games_away_schedule_idx
  ON games (away_team_id, season, scheduled_at);
```

The migration is additive, backed up by the existing migration runner, and idempotent.

## UI behavior

Extend the existing `player` view rather than replacing it:

1. Keep the current summary tiles, percentile profile, metrics, trend, and opponent aggregate card. Only basketball profiles
   receive the new canonical detail sections; football profiles keep their current summary-only behavior.
2. Add a dated Recent form strip. Each card shows date, opponent, result, points, and minutes; clicking it opens Match
   Center.
3. Add the paginated Game log table with date, opponent, result, minutes, points, 3PM, rebounds, assists, and rating in
   the compact view. Advanced counts remain available in the row detail or responsive expansion.
4. Add Previous and Upcoming team fixture lists. Each fixture links to Match Center.
5. Add a Match Center view to the tab state. It shows the status/score header, home and away team cards, and grouped player
   box-score tables, plus a back-to-player action when a player context exists.

The browser caches the most recent detail response per player/season/syncedAt during the session. Each new profile selection
uses an `AbortController` or monotonically increasing request token; a late response for a previously selected player is
ignored. A manual refresh or changed dataset `syncedAt` invalidates the cached detail response. The UI displays a loading
state while fetching, a retry action on network/API failure, a clear no-canonical-history message for unavailable seasons,
and `—` for unknown positions or missing values. Explicit zero values remain `0`.

## Testing and acceptance

### Server tests

Create `test/research-queries.test.js` using an in-memory database populated through the canonical promotion path. Cover:

- newest-first game-log ordering and bounded pagination;
- `result` derivation for home wins, away wins, ties, and unfinished games;
- a traded player retaining one ID while team/opponent context follows each game line;
- previous/upcoming schedule selection and five-row limits;
- Match Center grouping by home/away team and points/minutes/name ordering;
- missing scores and non-final game states remaining `null`/empty;
- unknown player/game errors and known player with unavailable canonical coverage;
- source URLs and provider points preserved exactly;
- invalid line team IDs excluded from both team groups with `dataQuality.excludedPlayerLines` incremented;
- line-level null positions replaced by stronger season evidence from `player_positions` without changing stored lines.

Extend `test/api.test.js` for route status codes, query validation, JSON shapes, and no-store headers. Extend
`test/migrations.test.js` for migration 2 and index presence. Add page assertions for the new view labels, loading/error
copy, and Match Center data attributes.

### Acceptance criteria

- Existing aggregate `/api/dataset` responses are unchanged for the same database state.
- A known 2026/27 player with canonical lines receives dated game rows and correct opponent/team context.
- A game-log row opens the corresponding Match Center without a full-page reload.
- A scheduled game is visible as a fixture but has no invented player stats or score.
- Unknown positions and missing stats render as `—`; explicit zeroes render as `0`.
- Pagination never returns more than 100 rows and remains deterministic.
- Historical seasons without canonical raw matches show an explicit unavailable state rather than synthesized data.
- `npm test` passes with all existing tests plus the new research-view tests.
- `http://localhost:3000/`, `/api/status`, `/api/dataset?sport=basketball`, a player game-log route, and a Match Center
  route return their expected success/error statuses against the current database.

## Out of scope and follow-up

After this slice is verified, the next Milestone B work is a Data Health view showing import runs, coverage, unresolved
identities, source freshness, and correction warnings. Prediction features remain Milestone C and must consume the same
canonical query boundary rather than reading browser-derived aggregates.
