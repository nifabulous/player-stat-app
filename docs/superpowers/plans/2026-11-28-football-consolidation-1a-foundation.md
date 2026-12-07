# Football Consolidation 1a: Foundation (Schema and Linking Library) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the football-native tables and the shared resolve, link and dedupe library that every later football importer writes through, with no production data touched.

**Architecture:** One new SQL migration creates the football tables. Five focused CommonJS modules (`football-normalize`, `football-entities`, `football-match-linking`, `football-team-linking`, `football-import`) sit behind a small facade, `server/football-linking.js`, which is the module the spec names. Every write goes through `importSourceSeason`, which normalizes a source season, links its teams globally from the fixture list, attaches matches without duplicating them, and writes lines and lineups in one transaction.

**Tech Stack:** Node.js 22.13+ (24.18 locally), built-in `node:sqlite` (`DatabaseSync`), `node:test`, `node:crypto`. No new npm dependencies.

**Spec:** `docs/superpowers/specs/2026-11-28-football-data-consolidation-design.md` (revision 2).

## Plan series

The spec is delivered in five plans. Each produces working, tested software on its own.

| Plan | Scope | Touches production data |
|---|---|---|
| **1a (this plan)** | Schema, normalization, entities, match dedupe, team linking, the season importer | No |
| 1b | FBref parquet export and import, Flashscore blob migration, provider unknown-versus-zero fixes, StatsBomb provider fixes and re-import, parity reports | Writes new tables only |
| 1c | `server/football-store.js`, `server/football-routes.js`, history and match-center cutover, redirects, frontend fixes, runbook | Switches readers and writers |
| 2 | Transfermarkt, Flashscore probe and backfill, player identity bridge, football-data.co.uk, FPL snapshots | Writes new tables only |
| 3 | Cleanup gates, checkpoint, blob deletion, backup prune, VACUUM | Deletes (each step confirmed) |

## Global Constraints

- Node `>=22.13` (`package.json` `engines`); CommonJS with `'use strict';` at the top of every file, as in the rest of `server/`.
- No new npm dependencies (`package.json` lists only `motion`).
- Every file in `server/`, `scripts/`, `public/` and `ml/` stays at or under 650 lines (`scripts/check-architecture.js`, enforced by `test/architecture.test.js`).
- Basketball behavior is unchanged: do not edit basketball tables, `server/identity.js`, `server/db.js` or any basketball route.
- NULL means not measured; 0 means measured zero. Writers never default a missing stat to 0.
- Football season ids are above 1,000,000 (`FOOTBALL_ID_FLOOR`), enforced by a `CHECK` in the migration.
- Tests open databases with `openDb(':memory:')` from `server/db.js`; in-memory databases skip the automatic backup (`server/db.js:73`).
- Run one test file with `node --disable-warning=ExperimentalWarning --test test/<name>.test.js`; the full suite with `npm test`; the budget check with `npm run architecture:check`.
- This folder is not a git repository. Every "Commit" step is skipped; tick the checkbox instead.
- Another session edits basketball files in this folder. Do not touch files outside this plan's file list.

## Refinements to the spec made while writing this plan

Each was verified by running the code below; the spec is updated to match in the same change.

1. **`server/football-linking.js` is a facade** over five focused modules, so no file approaches the 650-line budget and each can be tested alone.
2. **`football_source_ids.kind` is `team` or `player`.** Match mapping lives in `football_source_matches.match_id`, so a `match` kind would duplicate it.
3. **`football_source_matches` also stores `season_id`, `neutral_venue` and both source team names.** Team linking needs the names of teams that are not linked yet, and dedupe needs the venue flag.
4. **Team keys do not drop "city".** Dropping it would make "Manchester City" and "Manchester" look alike.
5. **Team linking measured on a 20-team double round-robin:** with 4 or more exact name matches per season it links 20 of 20 teams; with 0 to 2 it links nothing wrongly and sends the rest to review. `teamLinkOverrides` (`{source, sourceTeamId, sameAs: {source, sourceTeamId}}`) is how a reviewer resolves those seasons, and any override also seeds the support passes.
6. **Lines of a held match are not written.** They are written when the import is re-run after the review is resolved; the import is idempotent, so the re-run is safe.

## File structure

| File | Responsibility |
|---|---|
| `server/migrations/011-football-core.sql` (create) | Phase 1 football tables and indexes |
| `server/football-normalize.js` (create) | Pure rules: names, stop tokens, team keys, competition aliases, season labels, FBref birth dates and player keys |
| `server/football-entities.js` (create) | Competitions, seasons (id floor), teams, players, the source-id map, merge and split, orphan report |
| `server/football-match-linking.js` (create) | Source matches, match dedupe, held matches, the one-source-per-match selection |
| `server/football-team-linking.js` (create) | Global team linking from the fixture list |
| `server/football-import.js` (create) | Import runs, line and lineup writers, team-link overrides, `importSourceSeason` |
| `server/football-linking.js` (create) | Facade the spec names; later plans require only this module |
| `test/migrations.test.js` (modify) | Count migrations dynamically instead of hardcoding 10 |
| `test/football-schema.test.js` (create) | Migration uniqueness, tables, constraints |
| `test/football-normalize.test.js` (create) | Normalization rules |
| `test/football-entities.test.js` (create) | Resolve before write, merge, split, orphans |
| `test/football-match-linking.test.js` (create) | Dedupe, neutral venues, held matches, selection |
| `test/football-team-linking.test.js` (create) | Team linking on a synthetic season |
| `test/football-import.test.js` (create) | End-to-end season import through the facade |

Note: `server/football-matches.js` already exists and serves the match center from blobs. It is unrelated to the new `server/football-match-linking.js`; do not edit it in this plan.

---
### Task 1: Football tables migration

**Files:**
- Create: `server/migrations/011-football-core.sql`
- Modify: `test/migrations.test.js:10,22,31,36`
- Test: `test/football-schema.test.js`

**Interfaces:**
- Consumes: `openDb` from `server/db.js`; `MIGRATIONS` from `server/migrations.js` (each entry has `version`, `name`, `sql`).
- Produces: tables `football_competitions`, `football_seasons`, `football_teams`, `football_players`, `football_source_ids`, `football_matches`, `football_source_matches`, `football_player_lines`, `football_lineups`, `football_import_runs`, `football_blob_migrations`.

Before starting, run `ls server/migrations`. If a file starting `011-` already exists (another session may have added one), name this file with the next free number instead. The uniqueness test in Step 1 fails if two files share a number, because `server/migrations.js:12,24` would silently skip one of them.

- [ ] **Step 1: Write the failing schema test**

Create `test/football-schema.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {MIGRATIONS} = require('../server/migrations');

const FOOTBALL_TABLES = [
  'football_competitions', 'football_seasons', 'football_teams', 'football_players', 'football_source_ids',
  'football_matches', 'football_source_matches', 'football_player_lines', 'football_lineups',
  'football_import_runs', 'football_blob_migrations',
];

test('migration version prefixes are unique, so no migration is silently skipped', () => {
  const versions = MIGRATIONS.map(migration => migration.version);
  assert.equal(new Set(versions).size, versions.length, `duplicate versions in ${MIGRATIONS.map(m => m.name).join(', ')}`);
});

test('football core migration creates every football table empty', () => {
  const db = openDb(':memory:');
  for (const table of FOOTBALL_TABLES) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
  }
  db.close();
});

test('football season ids must sit above the 1,000,000 floor so they never collide with blob ids', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  assert.throws(() => db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (54, 'premier-league', '2026/27', 'split')").run(), /CHECK constraint failed/);
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.close();
});

test('football matches reject datetimes in match_date and a team playing itself', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO football_competitions (id, name, kind) VALUES ('premier-league', 'Premier League', 'league')").run();
  db.prepare("INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (1000001, 'premier-league', '2026/27', 'split')").run();
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_a', 'A'), ('ft_b', 'B')").run();
  const insert = "INSERT INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status) VALUES (?, 1000001, ?, ?, ?, 'scheduled')";
  assert.throws(() => db.prepare(insert).run('fm_1', '2026-08-21T19:00:00Z', 'ft_a', 'ft_b'), /CHECK constraint failed/);
  assert.throws(() => db.prepare(insert).run('fm_2', '2026-08-21', 'ft_a', 'ft_a'), /CHECK constraint failed/);
  db.prepare(insert).run('fm_3', '2026-08-21', 'ft_a', 'ft_b');
  db.close();
});
```

- [ ] **Step 2: Run it and confirm the table tests fail**

Run: `node --disable-warning=ExperimentalWarning --test test/football-schema.test.js`
Expected: the uniqueness test passes; the other three fail with `no such table: football_competitions`.

- [ ] **Step 3: Make the migration count dynamic in `test/migrations.test.js`**

The existing test hardcodes 10 migrations, so it breaks the moment any migration is added. Make these three edits:

Line 10, replace
```js
const {pendingMigrations, backupDatabase, applyMigrations} = require('../server/migrations');
```
with
```js
const {MIGRATIONS, pendingMigrations, backupDatabase, applyMigrations} = require('../server/migrations');
```

Line 22, replace
```js
  assert.equal(pendingMigrations(db).length, 10);
```
with
```js
  assert.equal(pendingMigrations(db).length, MIGRATIONS.length);
```

Lines 31 and 36 (identical), replace each
```js
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 10);
```
with
```js
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
```

- [ ] **Step 4: Write the migration**

Create `server/migrations/011-football-core.sql`:

```sql
CREATE TABLE IF NOT EXISTS football_competitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('league', 'cup', 'international'))
);

CREATE TABLE IF NOT EXISTS football_seasons (
  id INTEGER PRIMARY KEY CHECK (id > 1000000),
  competition_id TEXT NOT NULL REFERENCES football_competitions(id),
  label TEXT NOT NULL,
  season_format TEXT NOT NULL CHECK (season_format IN ('split', 'calendar')),
  start_date TEXT,
  end_date TEXT,
  UNIQUE (competition_id, label)
);

CREATE TABLE IF NOT EXISTS football_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  country TEXT
);

CREATE TABLE IF NOT EXISTS football_players (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  birth_date TEXT CHECK (birth_date IS NULL OR birth_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);

CREATE TABLE IF NOT EXISTS football_source_ids (
  source TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('team', 'player')),
  source_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  confidence TEXT NOT NULL CHECK (confidence IN ('exact', 'birth_date', 'anchored', 'name', 'manual')),
  source_name TEXT,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (source, kind, source_id)
);

CREATE TABLE IF NOT EXISTS football_matches (
  id TEXT PRIMARY KEY,
  season_id INTEGER NOT NULL REFERENCES football_seasons(id),
  match_date TEXT NOT NULL CHECK (match_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kickoff_time TEXT,
  home_team_id TEXT NOT NULL REFERENCES football_teams(id),
  away_team_id TEXT NOT NULL REFERENCES football_teams(id),
  neutral_venue INTEGER NOT NULL DEFAULT 0 CHECK (neutral_venue IN (0, 1)),
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled')),
  home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
  away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
  score_source TEXT,
  lines_source TEXT,
  lineups_source TEXT,
  CHECK (home_team_id <> away_team_id)
);

CREATE TABLE IF NOT EXISTS football_source_matches (
  source TEXT NOT NULL,
  source_match_id TEXT NOT NULL,
  match_id TEXT REFERENCES football_matches(id),
  season_id INTEGER NOT NULL REFERENCES football_seasons(id),
  season_label TEXT NOT NULL,
  match_date TEXT NOT NULL CHECK (match_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  kickoff_time TEXT,
  home_source_team_id TEXT NOT NULL,
  away_source_team_id TEXT NOT NULL,
  home_source_team_name TEXT NOT NULL,
  away_source_team_name TEXT NOT NULL,
  neutral_venue INTEGER NOT NULL DEFAULT 0 CHECK (neutral_venue IN (0, 1)),
  home_score INTEGER CHECK (home_score IS NULL OR home_score >= 0),
  away_score INTEGER CHECK (away_score IS NULL OR away_score >= 0),
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled')),
  source_url TEXT,
  PRIMARY KEY (source, source_match_id),
  CHECK (home_source_team_id <> away_source_team_id)
);

CREATE TABLE IF NOT EXISTS football_player_lines (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  source_player_id TEXT NOT NULL,
  player_id TEXT NOT NULL REFERENCES football_players(id),
  source_team_id TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES football_teams(id),
  position TEXT,
  minutes REAL NOT NULL CHECK (minutes >= 0),
  goals INTEGER,
  own_goals INTEGER,
  assists INTEGER,
  shots INTEGER,
  shots_on_target INTEGER,
  shots_outside_box INTEGER,
  key_passes INTEGER,
  passes INTEGER,
  passes_completed INTEGER,
  tackles INTEGER,
  interceptions INTEGER,
  aerials_attempted INTEGER,
  aerials_won INTEGER,
  fouls INTEGER,
  offsides INTEGER,
  yellow_cards INTEGER,
  red_cards INTEGER,
  xg REAL,
  xa REAL,
  shots_on_target_faced INTEGER,
  xgot_faced REAL,
  saves INTEGER,
  rating REAL,
  age_days INTEGER,
  PRIMARY KEY (match_id, source, source_player_id)
);

CREATE TABLE IF NOT EXISTS football_lineups (
  match_id TEXT NOT NULL REFERENCES football_matches(id),
  source TEXT NOT NULL,
  source_player_id TEXT NOT NULL,
  player_id TEXT NOT NULL REFERENCES football_players(id),
  source_team_id TEXT NOT NULL,
  team_id TEXT NOT NULL REFERENCES football_teams(id),
  role TEXT NOT NULL CHECK (role IN ('starter', 'sub_used', 'sub_unused')),
  PRIMARY KEY (match_id, source, source_player_id)
);

CREATE TABLE IF NOT EXISTS football_import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  competition_id TEXT,
  season_label TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'stopped')),
  matches_written INTEGER NOT NULL DEFAULT 0,
  lines_written INTEGER NOT NULL DEFAULT 0,
  lineups_written INTEGER NOT NULL DEFAULT 0,
  last_source_match_id TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS football_blob_migrations (
  blob_id INTEGER PRIMARY KEY,
  season_id INTEGER REFERENCES football_seasons(id),
  replaced_by TEXT NOT NULL CHECK (replaced_by IN ('migration', 'fbref-parquet', 'statsbomb-reimport')),
  parity_status TEXT NOT NULL CHECK (parity_status IN ('pending', 'passed', 'failed')),
  checked_at TEXT
);

CREATE INDEX IF NOT EXISTS football_matches_season_idx ON football_matches (season_id, match_date);
CREATE INDEX IF NOT EXISTS football_matches_home_idx ON football_matches (home_team_id, match_date);
CREATE INDEX IF NOT EXISTS football_matches_away_idx ON football_matches (away_team_id, match_date);
CREATE INDEX IF NOT EXISTS football_source_matches_season_idx ON football_source_matches (season_id, source);
CREATE INDEX IF NOT EXISTS football_source_matches_match_idx ON football_source_matches (match_id);
CREATE INDEX IF NOT EXISTS football_player_lines_player_idx ON football_player_lines (player_id, match_id);
CREATE INDEX IF NOT EXISTS football_player_lines_team_idx ON football_player_lines (team_id, match_id);
CREATE INDEX IF NOT EXISTS football_lineups_player_idx ON football_lineups (player_id);
CREATE INDEX IF NOT EXISTS football_source_ids_entity_idx ON football_source_ids (kind, entity_id);
```

- [ ] **Step 5: Run the schema and migration tests**

Run: `node --disable-warning=ExperimentalWarning --test test/football-schema.test.js test/migrations.test.js`
Expected: `ℹ pass 7`, `ℹ fail 0`.

- [ ] **Step 6: Commit** (skipped: not a git repository; tick the box)

### Task 2: Normalization rules

**Files:**
- Create: `server/football-normalize.js`
- Test: `test/football-normalize.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces (all pure functions):
  - `STOP_TOKENS: Set<string>`, `COMPETITIONS: Record<string, {name, country, kind, format, aliases}>`
  - `normalizeText(value) -> string`, `nameTokens(name) -> string[]`, `significantTokens(name) -> string[]`
  - `sharesSignificantToken(a, b) -> boolean`, `sameTokenSet(a, b) -> boolean`, `teamKey(name) -> string`
  - `competitionId(name) -> string` (throws on unknown names), `seasonFormat(competitionId, startYear) -> 'split'|'calendar'`
  - `normalizeSeason({source, competitionId, label}) -> {label, format}` (throws on unrecognized labels)
  - `birthDateFromAge(age, matchDate) -> 'YYYY-MM-DD'|null`, `ageDaysFromAge(age) -> number|null`
  - `fbrefPlayerKey({name, birthDate, fbrefTeamId, seasonLabel}) -> string`
  - `shiftDate(date, days) -> 'YYYY-MM-DD'`, `isoDate(value) -> boolean`

- [ ] **Step 1: Write the failing test**

Create `test/football-normalize.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeText, sharesSignificantToken, sameTokenSet, teamKey, competitionId, normalizeSeason,
  birthDateFromAge, ageDaysFromAge, fbrefPlayerKey, shiftDate,
} = require('../server/football-normalize');

test('normalizeText strips accents, case and punctuation', () => {
  assert.equal(normalizeText('Atlético  Madrid'), 'atletico madrid');
  assert.equal(normalizeText("N'Golo Kanté"), 'n golo kante');
  assert.equal(normalizeText(null), '');
});

test('name tokens ignore order and never match on a stop token alone', () => {
  assert.equal(sharesSignificantToken('Abraham Tammy', 'Tammy Abraham'), true);
  assert.equal(sameTokenSet('Abraham Tammy', 'Tammy Abraham'), true);
  assert.equal(sharesSignificantToken('Kevin De Bruyne', 'Frenkie de Jong'), false);
  assert.equal(sharesSignificantToken('Virgil van Dijk', 'Donny van de Beek'), false);
  assert.equal(sameTokenSet('de', 'de'), false);
});

test('teamKey removes club noise but keeps words that separate clubs', () => {
  assert.equal(teamKey('AC Milan'), teamKey('Milan'));
  assert.equal(teamKey('Manchester Utd'), teamKey('Manchester United'));
  assert.equal(teamKey('Brentford FC'), 'brentford');
  assert.notEqual(teamKey('Manchester City'), teamKey('Manchester United'));
});

test('competition names resolve through the alias map and unknown names fail', () => {
  assert.equal(competitionId('1. Bundesliga'), 'bundesliga');
  assert.equal(competitionId('Major League Soccer (MLS)'), 'mls');
  assert.equal(competitionId('premier league'), 'premier-league');
  assert.throws(() => competitionId('Isthmian League'), /unknown football competition "Isthmian League"/);
});

test('season labels normalize per source convention', () => {
  const cases = [
    [{source: 'fbref', competitionId: 'premier-league', label: '2024'}, {label: '2023/24', format: 'split'}],
    [{source: 'fbref', competitionId: 'premier-league', label: '2023-2024'}, {label: '2023/24', format: 'split'}],
    [{source: 'statsbomb', competitionId: 'la-liga', label: '2019/2020'}, {label: '2019/20', format: 'split'}],
    [{source: 'statsbomb', competitionId: 'fifa-world-cup', label: '2018'}, {label: '2018', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'premier-league', label: '2026/27'}, {label: '2026/27', format: 'split'}],
    [{source: 'flashscore', competitionId: 'mls', label: '2026'}, {label: '2026', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'j1-league', label: '2025'}, {label: '2025', format: 'calendar'}],
    [{source: 'flashscore', competitionId: 'j1-league', label: '2026'}, {label: '2026/27', format: 'split'}],
    [{source: 'flashscore', competitionId: 'uefa-champions-league', label: '1999/00'}, {label: '1999/00', format: 'split'}],
  ];
  for (const [input, expected] of cases) assert.deepEqual(normalizeSeason(input), expected, JSON.stringify(input));
  assert.throws(() => normalizeSeason({source: 'flashscore', competitionId: 'premier-league', label: '2026/28'}), /consecutive years/);
  assert.throws(() => normalizeSeason({source: 'flashscore', competitionId: 'premier-league', label: 'Apertura'}), /unrecognized season label/);
});

test('FBref years-days ages give an exact birth date that stays the same all season', () => {
  assert.equal(birthDateFromAge('19-014', '2020-09-19'), '2001-09-05');
  assert.equal(birthDateFromAge('19-057', '2020-11-01'), '2001-09-05');
  assert.equal(birthDateFromAge('0-365', '2001-02-28'), '2000-02-29');
  assert.equal(birthDateFromAge('20-001', '2020-03-01'), '2000-02-29');
  assert.equal(birthDateFromAge('', '2020-09-19'), null);
  assert.equal(birthDateFromAge('19', '2020-09-19'), null);
  assert.equal(ageDaysFromAge('19-014'), 6954);
});

test('FBref player keys use birth date, and fall back to team and season without an age', () => {
  assert.equal(fbrefPlayerKey({name: 'Nacho', birthDate: '1990-01-18'}), 'nacho|1990-01-18');
  assert.notEqual(fbrefPlayerKey({name: 'Nacho', birthDate: '1990-01-18'}), fbrefPlayerKey({name: 'Nacho', birthDate: '1986-05-18'}));
  assert.equal(fbrefPlayerKey({name: 'Nacho', birthDate: null, fbrefTeamId: '53a2f082', seasonLabel: '2020/21'}), 'nacho|53a2f082|2020/21');
});

test('shiftDate moves across month and year ends', () => {
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2026-03-01', -1), '2026-02-28');
  assert.throws(() => shiftDate('2026-03-01T00:00:00Z', 1), /expected YYYY-MM-DD/);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/football-normalize.test.js`
Expected: FAIL with `Cannot find module '../server/football-normalize'`.

- [ ] **Step 3: Implement**

Create `server/football-normalize.js`:

```js
'use strict';

// Pure normalization for football sources: names, team keys, competitions, season labels and birth dates.
// Nothing here touches the database, so every rule can be tested in isolation.

// Tokens that appear in many unrelated player names and must never count as the shared name token.
const STOP_TOKENS = new Set([
  'de', 'da', 'do', 'dos', 'das', 'del', 'la', 'le', 'van', 'von', 'der', 'den',
  'al', 'el', 'bin', 'ibn', 'junior', 'jr', 'filho', 'neto',
]);

// Club-name noise that differs between sources ("AC Milan" against "Milan"). "city" stays, because
// dropping it would make "Manchester City" and "Manchester" look alike.
const TEAM_NOISE = new Set(['fc', 'cf', 'afc', 'sc', 'ac', 'club', 'cd', 'ud', 'sd', 'fk', 'sk', 'bk', 'the']);
const TEAM_WORDS = new Map([['utd', 'united']]);

const COMPETITIONS = Object.freeze({
  'premier-league': {name: 'Premier League', country: 'England', kind: 'league', format: 'split', aliases: []},
  'la-liga': {name: 'La Liga', country: 'Spain', kind: 'league', format: 'split', aliases: []},
  'bundesliga': {name: 'Bundesliga', country: 'Germany', kind: 'league', format: 'split', aliases: ['1. Bundesliga']},
  'serie-a': {name: 'Serie A', country: 'Italy', kind: 'league', format: 'split', aliases: []},
  'ligue-1': {name: 'Ligue 1', country: 'France', kind: 'league', format: 'split', aliases: []},
  'eredivisie': {name: 'Eredivisie', country: 'Netherlands', kind: 'league', format: 'split', aliases: []},
  'primeira-liga': {name: 'Primeira Liga', country: 'Portugal', kind: 'league', format: 'split', aliases: []},
  'belgian-pro-league': {name: 'Belgian Pro League', country: 'Belgium', kind: 'league', format: 'split', aliases: []},
  'scottish-premiership': {name: 'Scottish Premiership', country: 'Scotland', kind: 'league', format: 'split', aliases: []},
  'turkish-super-lig': {name: 'Turkish Super Lig', country: 'Turkey', kind: 'league', format: 'split', aliases: []},
  'austrian-bundesliga': {name: 'Austrian Bundesliga', country: 'Austria', kind: 'league', format: 'split', aliases: []},
  'swiss-super-league': {name: 'Swiss Super League', country: 'Switzerland', kind: 'league', format: 'split', aliases: []},
  'saudi-pro-league': {name: 'Saudi Pro League', country: 'Saudi Arabia', kind: 'league', format: 'split', aliases: []},
  'liga-mx': {name: 'Liga MX', country: 'Mexico', kind: 'league', format: 'split', aliases: []},
  'mls': {name: 'Major League Soccer', country: 'United States', kind: 'league', format: 'calendar', aliases: ['Major League Soccer (MLS)', 'MLS']},
  'brazilian-serie-a': {name: 'Brazilian Serie A', country: 'Brazil', kind: 'league', format: 'calendar', aliases: []},
  'argentine-liga-profesional': {name: 'Argentine Liga Profesional', country: 'Argentina', kind: 'league', format: 'calendar', aliases: []},
  // J1 League moved to an August-to-June season from 2026/27; seasonFormat handles the switch.
  'j1-league': {name: 'J1 League', country: 'Japan', kind: 'league', format: 'calendar', aliases: []},
  'k-league-1': {name: 'K League 1', country: 'South Korea', kind: 'league', format: 'calendar', aliases: []},
  'chinese-super-league': {name: 'Chinese Super League', country: 'China', kind: 'league', format: 'calendar', aliases: []},
  'uefa-champions-league': {name: 'UEFA Champions League', country: null, kind: 'cup', format: 'split', aliases: ['Champions League']},
  'uefa-europa-league': {name: 'UEFA Europa League', country: null, kind: 'cup', format: 'split', aliases: ['Europa League']},
  'uefa-nations-league': {name: 'UEFA Nations League', country: null, kind: 'international', format: 'split', aliases: []},
  'fifa-world-cup': {name: 'FIFA World Cup', country: null, kind: 'international', format: 'calendar', aliases: []},
  'uefa-euro': {name: 'UEFA Euro', country: null, kind: 'international', format: 'calendar', aliases: []},
  'copa-america': {name: 'Copa America', country: null, kind: 'international', format: 'calendar', aliases: []},
  'africa-cup-of-nations': {name: 'African Cup of Nations', country: null, kind: 'international', format: 'calendar', aliases: ['Africa Cup of Nations', 'AFCON']},
});

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function nameTokens(name) {
  const text = normalizeText(name);
  return text ? text.split(' ') : [];
}

function significantTokens(name) {
  return nameTokens(name).filter(token => !STOP_TOKENS.has(token));
}

// True when two names share at least one token that is not a stop token. Order does not matter,
// so "Abraham Tammy" and "Tammy Abraham" agree.
function sharesSignificantToken(left, right) {
  const tokens = new Set(significantTokens(left));
  return significantTokens(right).some(token => tokens.has(token));
}

function sameTokenSet(left, right) {
  const a = [...new Set(significantTokens(left))].sort();
  const b = [...new Set(significantTokens(right))].sort();
  return a.length > 0 && a.length === b.length && a.every((token, index) => token === b[index]);
}

function teamKey(name) {
  return nameTokens(name)
    .map(token => TEAM_WORDS.get(token) || token)
    .filter(token => !TEAM_NOISE.has(token))
    .join(' ');
}

const COMPETITION_BY_NAME = new Map();
for (const [id, meta] of Object.entries(COMPETITIONS)) {
  for (const name of [meta.name, ...meta.aliases]) COMPETITION_BY_NAME.set(normalizeText(name), id);
}

// Unknown names fail loudly instead of creating a competition nobody reviewed.
function competitionId(name) {
  const id = COMPETITION_BY_NAME.get(normalizeText(name));
  if (!id) throw new Error(`unknown football competition "${name}"; add it to COMPETITIONS in server/football-normalize.js`);
  return id;
}

function seasonFormat(id, startYear) {
  const meta = COMPETITIONS[id];
  if (!meta) throw new Error(`unknown football competition id "${id}"`);
  if (id === 'j1-league' && startYear >= 2026) return 'split';
  return meta.format;
}

function splitSeason(startYear) {
  return {label: `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}`, format: 'split'};
}

function calendarSeason(year) {
  return {label: String(year), format: 'calendar'};
}

// Maps a source's own season label to the canonical label for that competition.
// FBref writes the end year ("2024" is 2023/24); Transfermarkt writes the start year; the others
// write either "YYYY/YY", "YYYY/YYYY", "YYYY-YYYY" or a calendar "YYYY".
function normalizeSeason({source, competitionId: id, label}) {
  const text = String(label ?? '').trim();
  let match = text.match(/^(\d{4})[/-](\d{4})$/);
  if (match) {
    const start = Number(match[1]);
    if (Number(match[2]) !== start + 1) throw new Error(`season "${label}" does not span consecutive years`);
    return splitSeason(start);
  }
  match = text.match(/^(\d{4})\/(\d{2})$/);
  if (match) {
    const start = Number(match[1]);
    if (Number(match[2]) !== (start + 1) % 100) throw new Error(`season "${label}" does not span consecutive years`);
    return splitSeason(start);
  }
  match = text.match(/^(\d{4})$/);
  if (match) {
    const year = Number(match[1]);
    if (source === 'fbref') return seasonFormat(id, year - 1) === 'split' ? splitSeason(year - 1) : calendarSeason(year);
    return seasonFormat(id, year) === 'split' ? splitSeason(year) : calendarSeason(year);
  }
  throw new Error(`unrecognized season label "${label}" from ${source}`);
}

function isoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));
}

// FBref ages read "years-days" on the match date ("19-014" on 2020-09-19 means born 2001-09-05).
function birthDateFromAge(age, matchDate) {
  const match = String(age ?? '').trim().match(/^(\d{1,2})-(\d{1,3})$/);
  if (!match || !isoDate(matchDate)) return null;
  const date = new Date(`${matchDate}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() - Number(match[1]));
  date.setUTCDate(date.getUTCDate() - Number(match[2]));
  return date.toISOString().slice(0, 10);
}

function ageDaysFromAge(age) {
  const match = String(age ?? '').trim().match(/^(\d{1,2})-(\d{1,3})$/);
  return match ? Math.round(Number(match[1]) * 365.25 + Number(match[2])) : null;
}

// FBref publishes no player id. Name plus exact birth date identifies a player across seasons and clubs;
// the rare row without an age falls back to name, FBref team and season, and is reviewed.
function fbrefPlayerKey({name, birthDate, fbrefTeamId, seasonLabel}) {
  const base = normalizeText(name);
  return birthDate ? `${base}|${birthDate}` : `${base}|${fbrefTeamId}|${seasonLabel}`;
}

function shiftDate(date, days) {
  if (!isoDate(date)) throw new Error(`expected YYYY-MM-DD, got "${date}"`);
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

module.exports = {
  STOP_TOKENS,
  COMPETITIONS,
  normalizeText,
  nameTokens,
  significantTokens,
  sharesSignificantToken,
  sameTokenSet,
  teamKey,
  competitionId,
  seasonFormat,
  normalizeSeason,
  birthDateFromAge,
  ageDaysFromAge,
  fbrefPlayerKey,
  shiftDate,
  isoDate,
};
```

- [ ] **Step 4: Run the test**

Run: `node --disable-warning=ExperimentalWarning --test test/football-normalize.test.js`
Expected: `ℹ pass 8`, `ℹ fail 0`.

- [ ] **Step 5: Commit** (skipped: not a git repository; tick the box)

### Task 3: Entities and the source-id map

**Files:**
- Create: `server/football-entities.js`
- Test: `test/football-entities.test.js`

**Interfaces:**
- Consumes: `COMPETITIONS`, `competitionId` from `server/football-normalize.js` (Task 2); the tables from Task 1.
- Produces:
  - `FOOTBALL_ID_FLOOR = 1000000`, `stamp(now) -> string` (accepts a function, a string or nothing)
  - `ensureCompetition(db, name) -> {id, name, country, kind}`
  - `ensureSeason(db, {competitionId, label, format}) -> number` (first id is 1000001)
  - `refreshSeasonDates(db, seasonId) -> void`
  - `resolve(db, source, kind, sourceId) -> string|null`
  - `mapSourceId(db, {source, kind, sourceId, entityId, confidence, sourceName?, now}) -> void`
  - `createTeam(db, {name, country?}) -> string` (`ft_` + UUID), `createPlayer(db, {name, birthDate?}) -> string` (`fp_` + UUID)
  - `resolveOrCreatePlayer(db, {source, sourcePlayerId, name, birthDate?, now}) -> string`
  - `mergePlayers(db, {fromId, intoId}) -> string` (throws when the two share a match in one source, or both hold ids from one non-FBref source)
  - `splitSourcePlayer(db, {source, sourcePlayerId, name, now}) -> string` (undoes a merge for one source id)
  - `orphanReport(db) -> {teams: object[], players: object[], ok: boolean}`

Note: `node:sqlite` returns rows with a null prototype. Code that hands rows to callers copies them (`{...row}`), and tests compare with `{...row}`, otherwise `assert.deepEqual` fails on identical-looking objects.

- [ ] **Step 1: Write the failing test**

Create `test/football-entities.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {
  FOOTBALL_ID_FLOOR, ensureCompetition, ensureSeason, resolve, mapSourceId, createTeam,
  resolveOrCreatePlayer, mergePlayers, splitSourcePlayer, orphanReport,
} = require('../server/football-entities');

const NOW = '2026-11-28T12:00:00.000Z';

function seedMatch(db, {matchId = 'fm_1', source, sourcePlayerId, playerId, teamId}) {
  db.prepare(`INSERT OR IGNORE INTO football_matches (id, season_id, match_date, home_team_id, away_team_id, status)
    VALUES (?, ?, '2026-08-21', ?, ?, 'finished')`).run(matchId, 1000001, 'ft_home', 'ft_away');
  db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes)
    VALUES (?, ?, ?, ?, 'src-team', ?, 90)`).run(matchId, source, sourcePlayerId, playerId, teamId);
}

function freshDb() {
  const db = openDb(':memory:');
  const competition = ensureCompetition(db, 'Premier League');
  ensureSeason(db, {competitionId: competition.id, label: '2026/27', format: 'split'});
  db.prepare("INSERT INTO football_teams (id, name) VALUES ('ft_home', 'Home'), ('ft_away', 'Away')").run();
  return db;
}

test('season ids start at 1,000,001 and are reused for the same competition and label', () => {
  const db = openDb(':memory:');
  const pl = ensureCompetition(db, 'Premier League');
  assert.deepEqual(pl, {id: 'premier-league', name: 'Premier League', country: 'England', kind: 'league'});
  const first = ensureSeason(db, {competitionId: pl.id, label: '2026/27', format: 'split'});
  assert.equal(first, FOOTBALL_ID_FLOOR + 1);
  assert.equal(ensureSeason(db, {competitionId: pl.id, label: '2026/27', format: 'split'}), first);
  assert.equal(ensureSeason(db, {competitionId: pl.id, label: '2025/26', format: 'split'}), first + 1);
  assert.throws(() => ensureCompetition(db, 'Isthmian League'), /unknown football competition/);
  db.close();
});

test('resolve before write: a known source id always returns its entity', () => {
  const db = freshDb();
  const id = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'nkVV0IXb', name: 'Raya David', now: NOW});
  assert.equal(resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'nkVV0IXb', name: 'Raya David', birthDate: '1995-09-15', now: NOW}), id);
  assert.equal(db.prepare('SELECT birth_date AS b FROM football_players WHERE id = ?').get(id).b, '1995-09-15');
  assert.equal(resolve(db, 'flashscore', 'player', 'nkVV0IXb'), id);
  assert.equal(resolve(db, 'flashscore', 'player', 'missing'), null);
  db.close();
});

test('mapSourceId rejects unknown kinds and confidence levels', () => {
  const db = freshDb();
  const team = createTeam(db, {name: 'Arsenal', country: 'England'});
  assert.throws(() => mapSourceId(db, {source: 'fbref', kind: 'match', sourceId: 'x', entityId: team, confidence: 'exact', now: NOW}), /unknown source id kind/);
  assert.throws(() => mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: 'x', entityId: team, confidence: 'guess', now: NOW}), /unknown link confidence/);
  db.close();
});

test('a merge moves lines and source ids, and splitSourcePlayer undoes it', () => {
  const db = freshDb();
  const fbref = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'tammy abraham|1997-10-02', name: 'Tammy Abraham', birthDate: '1997-10-02', now: NOW});
  const flash = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-abraham', name: 'Abraham Tammy', now: NOW});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'tammy abraham|1997-10-02', playerId: fbref, teamId: 'ft_home'});
  seedMatch(db, {matchId: 'fm_2', source: 'flashscore', sourcePlayerId: 'fs-abraham', playerId: flash, teamId: 'ft_home'});
  mergePlayers(db, {fromId: flash, intoId: fbref});
  assert.equal(resolve(db, 'flashscore', 'player', 'fs-abraham'), fbref);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_lines WHERE player_id = ?').get(fbref).n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_players WHERE id = ?').get(flash).n, 0);
  const restored = splitSourcePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-abraham', name: 'Abraham Tammy', now: NOW});
  assert.equal(resolve(db, 'flashscore', 'player', 'fs-abraham'), restored);
  assert.equal(db.prepare("SELECT player_id AS p FROM football_player_lines WHERE match_id = 'fm_2'").get().p, restored);
  assert.equal(db.prepare("SELECT player_id AS p FROM football_player_lines WHERE match_id = 'fm_1'").get().p, fbref);
  assert.equal(orphanReport(db).ok, true);
  db.close();
});

test('a merge is refused when both players have lines from one source in the same match', () => {
  const db = freshDb();
  const a = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'nacho|1990-01-18', name: 'Nacho', now: NOW});
  const b = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'nacho|1986-05-18', name: 'Nacho', now: NOW});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'nacho|1990-01-18', playerId: a, teamId: 'ft_home'});
  seedMatch(db, {matchId: 'fm_1', source: 'fbref', sourcePlayerId: 'nacho|1986-05-18', playerId: b, teamId: 'ft_away'});
  assert.throws(() => mergePlayers(db, {fromId: b, intoId: a}), /both appear in fbref match fm_1/);
  db.close();
});

test('a merge is refused when both players already hold an id from the same non-FBref source', () => {
  const db = freshDb();
  const a = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-1', name: 'Player One', now: NOW});
  const b = resolveOrCreatePlayer(db, {source: 'flashscore', sourcePlayerId: 'fs-2', name: 'Player One', now: NOW});
  assert.throws(() => mergePlayers(db, {fromId: b, intoId: a}), /both hold flashscore ids/);
  const c = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'one|2000-01-01', name: 'Player One', now: NOW});
  const d = resolveOrCreatePlayer(db, {source: 'fbref', sourcePlayerId: 'one|2000-01-01|alt', name: 'Player One', now: NOW});
  assert.equal(mergePlayers(db, {fromId: d, intoId: c}), c);
  db.close();
});

test('orphanReport flags a source id whose entity is gone', () => {
  const db = freshDb();
  mapSourceId(db, {source: 'fbref', kind: 'team', sourceId: '18bb7c10', entityId: 'ft_missing', confidence: 'exact', now: NOW});
  const report = orphanReport(db);
  assert.equal(report.ok, false);
  assert.deepEqual(report.teams, [{source: 'fbref', sourceId: '18bb7c10', entityId: 'ft_missing'}]);
  db.close();
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/football-entities.test.js`
Expected: FAIL with `Cannot find module '../server/football-entities'`.

- [ ] **Step 3: Implement**

Create `server/football-entities.js`:

```js
'use strict';

// Football entities (competitions, seasons, teams, players) and the source-id map every writer resolves through.

const crypto = require('node:crypto');
const {COMPETITIONS, competitionId: lookupCompetitionId} = require('./football-normalize');

// Football season ids start above every historical_datasets id, so one id works in fmd, /api/history and compare.
const FOOTBALL_ID_FLOOR = 1000000;
const CONFIDENCE = new Set(['exact', 'birth_date', 'anchored', 'name', 'manual']);
const KINDS = new Set(['team', 'player']);
// FBref keys a player by name and birth date, which already proves two keys are one person.
const MULTI_ID_SOURCES = new Set(['fbref']);

function stamp(now) {
  return typeof now === 'function' ? now() : (now || new Date().toISOString());
}

function ensureCompetition(db, name) {
  const id = lookupCompetitionId(name);
  const meta = COMPETITIONS[id];
  db.prepare('INSERT INTO football_competitions (id, name, country, kind) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
    .run(id, meta.name, meta.country, meta.kind);
  return {id, name: meta.name, country: meta.country, kind: meta.kind};
}

function ensureSeason(db, {competitionId, label, format}) {
  const existing = db.prepare('SELECT id FROM football_seasons WHERE competition_id = ? AND label = ?').get(competitionId, label);
  if (existing) return existing.id;
  const next = db.prepare('SELECT COALESCE(MAX(id), ?) + 1 AS id FROM football_seasons').get(FOOTBALL_ID_FLOOR).id;
  db.prepare('INSERT INTO football_seasons (id, competition_id, label, season_format) VALUES (?, ?, ?, ?)')
    .run(next, competitionId, label, format);
  return next;
}

function refreshSeasonDates(db, seasonId) {
  db.prepare(`UPDATE football_seasons SET
      start_date = (SELECT MIN(match_date) FROM football_source_matches WHERE season_id = ?),
      end_date = (SELECT MAX(match_date) FROM football_source_matches WHERE season_id = ?)
    WHERE id = ?`).run(seasonId, seasonId, seasonId);
}

function resolve(db, source, kind, sourceId) {
  const row = db.prepare('SELECT entity_id AS entityId FROM football_source_ids WHERE source = ? AND kind = ? AND source_id = ?')
    .get(source, kind, String(sourceId));
  return row ? row.entityId : null;
}

function mapSourceId(db, {source, kind, sourceId, entityId, confidence, sourceName = null, now}) {
  if (!KINDS.has(kind)) throw new Error(`unknown source id kind "${kind}"`);
  if (!CONFIDENCE.has(confidence)) throw new Error(`unknown link confidence "${confidence}"`);
  db.prepare(`INSERT INTO football_source_ids (source, kind, source_id, entity_id, confidence, source_name, linked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, kind, source_id) DO UPDATE SET
      entity_id = excluded.entity_id,
      confidence = excluded.confidence,
      source_name = COALESCE(excluded.source_name, football_source_ids.source_name),
      linked_at = excluded.linked_at`)
    .run(source, kind, String(sourceId), entityId, confidence, sourceName, stamp(now));
}

function createTeam(db, {name, country = null}) {
  const id = `ft_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO football_teams (id, name, country) VALUES (?, ?, ?)').run(id, name, country);
  return id;
}

function createPlayer(db, {name, birthDate = null}) {
  const id = `fp_${crypto.randomUUID()}`;
  db.prepare('INSERT INTO football_players (id, display_name, birth_date) VALUES (?, ?, ?)').run(id, name, birthDate);
  return id;
}

// Resolve before write: a known source id always lands on its entity, including after merges.
function resolveOrCreatePlayer(db, {source, sourcePlayerId, name, birthDate = null, now}) {
  const existing = resolve(db, source, 'player', sourcePlayerId);
  if (existing) {
    if (birthDate) db.prepare('UPDATE football_players SET birth_date = ? WHERE id = ? AND birth_date IS NULL').run(birthDate, existing);
    return existing;
  }
  const id = createPlayer(db, {name, birthDate});
  mapSourceId(db, {source, kind: 'player', sourceId: sourcePlayerId, entityId: id, confidence: 'exact', sourceName: name, now});
  return id;
}

function playerSources(db, playerId) {
  return db.prepare("SELECT DISTINCT source FROM football_source_ids WHERE kind = 'player' AND entity_id = ?")
    .all(playerId).map(row => row.source);
}

// Moves everything of fromId onto intoId. Refuses when the two share a match in one source (they cannot be
// one person) or when both already hold an id from the same source. source_player_id is never touched,
// so splitSourcePlayer can undo the merge.
function mergePlayers(db, {fromId, intoId}) {
  if (fromId === intoId) return intoId;
  for (const table of ['football_player_lines', 'football_lineups']) {
    const clash = db.prepare(`SELECT a.match_id AS matchId, a.source FROM ${table} a
        JOIN ${table} b ON b.match_id = a.match_id AND b.source = a.source
      WHERE a.player_id = ? AND b.player_id = ? LIMIT 1`).get(fromId, intoId);
    if (clash) throw new Error(`players ${fromId} and ${intoId} both appear in ${clash.source} match ${clash.matchId}`);
  }
  const intoSources = new Set(playerSources(db, intoId));
  const shared = playerSources(db, fromId).filter(source => intoSources.has(source) && !MULTI_ID_SOURCES.has(source));
  if (shared.length) throw new Error(`players ${fromId} and ${intoId} both hold ${shared.join(', ')} ids`);
  db.prepare('UPDATE football_player_lines SET player_id = ? WHERE player_id = ?').run(intoId, fromId);
  db.prepare('UPDATE football_lineups SET player_id = ? WHERE player_id = ?').run(intoId, fromId);
  db.prepare("UPDATE football_source_ids SET entity_id = ? WHERE kind = 'player' AND entity_id = ?").run(intoId, fromId);
  db.prepare(`UPDATE football_players SET birth_date = COALESCE(birth_date, (SELECT birth_date FROM football_players WHERE id = ?))
    WHERE id = ?`).run(fromId, intoId);
  db.prepare('DELETE FROM football_players WHERE id = ?').run(fromId);
  return intoId;
}

// Undo for a merge: gives one source player id its own entity again, with its lines and lineups.
function splitSourcePlayer(db, {source, sourcePlayerId, name, now}) {
  const current = resolve(db, source, 'player', sourcePlayerId);
  if (!current) throw new Error(`no ${source} player ${sourcePlayerId}`);
  const birthDate = db.prepare('SELECT birth_date AS birthDate FROM football_players WHERE id = ?').get(current).birthDate;
  const id = createPlayer(db, {name, birthDate});
  mapSourceId(db, {source, kind: 'player', sourceId: sourcePlayerId, entityId: id, confidence: 'manual', sourceName: name, now});
  db.prepare('UPDATE football_player_lines SET player_id = ? WHERE source = ? AND source_player_id = ?').run(id, source, String(sourcePlayerId));
  db.prepare('UPDATE football_lineups SET player_id = ? WHERE source = ? AND source_player_id = ?').run(id, source, String(sourcePlayerId));
  return id;
}

// Every mapped source id must point at an entity that exists.
function orphanReport(db) {
  // node:sqlite rows have a null prototype; copy them so callers get plain objects.
  const teams = db.prepare(`SELECT source, source_id AS sourceId, entity_id AS entityId FROM football_source_ids s
    WHERE kind = 'team' AND NOT EXISTS (SELECT 1 FROM football_teams t WHERE t.id = s.entity_id)`).all().map(row => ({...row}));
  const players = db.prepare(`SELECT source, source_id AS sourceId, entity_id AS entityId FROM football_source_ids s
    WHERE kind = 'player' AND NOT EXISTS (SELECT 1 FROM football_players p WHERE p.id = s.entity_id)`).all().map(row => ({...row}));
  return {teams, players, ok: teams.length === 0 && players.length === 0};
}

module.exports = {
  FOOTBALL_ID_FLOOR,
  stamp,
  ensureCompetition,
  ensureSeason,
  refreshSeasonDates,
  resolve,
  mapSourceId,
  createTeam,
  createPlayer,
  resolveOrCreatePlayer,
  mergePlayers,
  splitSourcePlayer,
  orphanReport,
};
```

- [ ] **Step 4: Run the test**

Run: `node --disable-warning=ExperimentalWarning --test test/football-entities.test.js`
Expected: `ℹ pass 7`, `ℹ fail 0`.

- [ ] **Step 5: Commit** (skipped: not a git repository; tick the box)

### Task 4: Source matches, dedupe and one-source selection

**Files:**
- Create: `server/football-match-linking.js`
- Test: `test/football-match-linking.test.js`

**Interfaces:**
- Consumes: `shiftDate` (Task 2); `resolve` (Task 3).
- Produces:
  - `LINES_PRIORITY = ['fbref', 'flashscore', 'statsbomb', 'transfermarkt']`
  - `LINEUPS_PRIORITY = ['statsbomb', 'flashscore', 'transfermarkt']`
  - `SCORE_PRIORITY = ['fbref', 'flashscore', 'football-data', 'transfermarkt', 'statsbomb']`
  - `stageSourceMatch(db, {source, sourceMatchId, seasonId, seasonLabel, matchDate, kickoffTime?, homeSourceTeamId, awaySourceTeamId, homeName, awayName, neutralVenue?, homeScore?, awayScore?, status, sourceUrl?}) -> void`
  - `attachSourceMatch(db, {source, sourceMatchId}) -> {matchId: string|null, held: boolean, reason?: string}`
  - `recomputeMatch(db, matchId) -> void` (sets `match_date`, `kickoff_time`, `status`, scores, `score_source`, `lines_source`, `lineups_source`)
  - `seasonMatchCounts(db, seasonId) -> {entityMatches: number, bySource: Record<string, {total, attached, held}>}`

Source names used across all plans: `fbref`, `flashscore`, `statsbomb`, `transfermarkt`, `football-data`, `fpl`.

- [ ] **Step 1: Write the failing test**

Create `test/football-match-linking.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {ensureCompetition, ensureSeason, createTeam, mapSourceId, resolveOrCreatePlayer} = require('../server/football-entities');
const {stageSourceMatch, attachSourceMatch, recomputeMatch, seasonMatchCounts} = require('../server/football-match-linking');

const NOW = '2026-11-28T12:00:00.000Z';

function setup({competition = 'Premier League'} = {}) {
  const db = openDb(':memory:');
  const comp = ensureCompetition(db, competition);
  const seasonId = ensureSeason(db, {competitionId: comp.id, label: '2023/24', format: 'split'});
  const arsenal = createTeam(db, {name: 'Arsenal'});
  const wolves = createTeam(db, {name: 'Wolverhampton Wanderers'});
  for (const [source, ids] of Object.entries({fbref: ['fb-ars', 'fb-wol'], flashscore: ['fs-ars', 'fs-wol'], 'football-data': ['fd-ars', 'fd-wol']})) {
    mapSourceId(db, {source, kind: 'team', sourceId: ids[0], entityId: arsenal, confidence: 'exact', now: NOW});
    mapSourceId(db, {source, kind: 'team', sourceId: ids[1], entityId: wolves, confidence: 'exact', now: NOW});
  }
  return {db, seasonId, arsenal, wolves};
}

function stage(db, seasonId, source, overrides = {}) {
  const prefix = source === 'fbref' ? 'fb' : source === 'flashscore' ? 'fs' : 'fd';
  const row = {
    source, sourceMatchId: `${prefix}-m1`, seasonId, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: `${prefix}-ars`, awaySourceTeamId: `${prefix}-wol`, homeName: 'Arsenal', awayName: 'Wolves',
    status: 'finished', homeScore: 2, awayScore: 1, ...overrides,
  };
  stageSourceMatch(db, row);
  return attachSourceMatch(db, {source, sourceMatchId: row.sourceMatchId});
}

test('the same fixture from three sources, a day apart, becomes one entity match', () => {
  const {db, seasonId} = setup();
  const a = stage(db, seasonId, 'flashscore', {matchDate: '2023-08-12', homeScore: 2, awayScore: 1});
  const b = stage(db, seasonId, 'fbref', {matchDate: '2023-08-13', homeScore: 2, awayScore: 1, kickoffTime: '15:00'});
  const c = stage(db, seasonId, 'football-data', {matchDate: '2023-08-12'});
  assert.equal(a.held, false);
  assert.equal(b.matchId, a.matchId);
  assert.equal(c.matchId, a.matchId);
  const match = db.prepare('SELECT match_date AS d, kickoff_time AS k, score_source AS s, status FROM football_matches').get();
  assert.deepEqual({...match}, {d: '2023-08-13', k: '15:00', s: 'fbref', status: 'finished'});
  assert.deepEqual(seasonMatchCounts(db, seasonId).entityMatches, 1);
  db.close();
});

test('two matches from one source are never merged, even on adjacent days', () => {
  const {db, seasonId} = setup();
  const first = stage(db, seasonId, 'flashscore', {sourceMatchId: 'fs-m1', matchDate: '2023-08-12'});
  const second = stage(db, seasonId, 'flashscore', {sourceMatchId: 'fs-m2', matchDate: '2023-08-13'});
  assert.notEqual(first.matchId, second.matchId);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 2);
  db.close();
});

test('swapped home and away only merge for neutral venues', () => {
  const {db, seasonId} = setup();
  const home = stage(db, seasonId, 'fbref');
  const swapped = stage(db, seasonId, 'flashscore', {homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', homeName: 'Wolves', awayName: 'Arsenal'});
  assert.notEqual(home.matchId, swapped.matchId);
  const neutral = setup({competition: 'FIFA World Cup'});
  const x = stage(neutral.db, neutral.seasonId, 'fbref', {neutralVenue: true});
  const y = stage(neutral.db, neutral.seasonId, 'flashscore', {homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', neutralVenue: true});
  assert.equal(x.matchId, y.matchId);
  db.close();
  neutral.db.close();
});

test('a source match with an unlinked team is held and creates no entity match', () => {
  const {db, seasonId} = setup();
  const held = stage(db, seasonId, 'flashscore', {homeSourceTeamId: 'fs-unknown', homeName: 'Unknown FC'});
  assert.deepEqual(held, {matchId: null, held: true, reason: 'team not linked'});
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 0);
  assert.deepEqual(seasonMatchCounts(db, seasonId).bySource.flashscore, {total: 1, attached: 0, held: 1});
  db.close();
});

test('lines_source follows priority, and a later higher-priority source takes over without deleting lines', () => {
  const {db, seasonId, arsenal} = setup();
  const {matchId} = stage(db, seasonId, 'flashscore');
  stage(db, seasonId, 'fbref');
  const line = (source, sourcePlayerId) => {
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId, name: 'Bukayo Saka', now: NOW});
    db.prepare(`INSERT INTO football_player_lines (match_id, source, source_player_id, player_id, source_team_id, team_id, minutes, goals)
      VALUES (?, ?, ?, ?, 'x', ?, 90, 1)`).run(matchId, source, sourcePlayerId, playerId, arsenal);
    recomputeMatch(db, matchId);
  };
  line('transfermarkt', 'tm-433177');
  assert.equal(db.prepare('SELECT lines_source AS s FROM football_matches').get().s, 'transfermarkt');
  line('fbref', 'bukayo saka|2001-09-05');
  assert.equal(db.prepare('SELECT lines_source AS s FROM football_matches').get().s, 'fbref');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_player_lines').get().n, 2);
  db.close();
});

test('lineups_source prefers a source with 11 starters per side, else the fullest source', () => {
  const {db, seasonId, arsenal, wolves} = setup();
  const {matchId} = stage(db, seasonId, 'flashscore');
  const lineup = (source, teamId, role, count) => {
    for (let i = 0; i < count; i += 1) {
      const id = `${source}-${teamId}-${role}-${i}`;
      const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: id, name: id, now: NOW});
      db.prepare(`INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
        VALUES (?, ?, ?, ?, 'x', ?, ?)`).run(matchId, source, id, playerId, teamId, role);
    }
    recomputeMatch(db, matchId);
  };
  lineup('flashscore', arsenal, 'sub_unused', 9);
  assert.equal(db.prepare('SELECT lineups_source AS s FROM football_matches').get().s, 'flashscore');
  lineup('transfermarkt', arsenal, 'starter', 11);
  lineup('transfermarkt', wolves, 'starter', 11);
  assert.equal(db.prepare('SELECT lineups_source AS s FROM football_matches').get().s, 'transfermarkt');
  db.close();
});

test('re-staging with changed teams detaches the entity link instead of corrupting it', () => {
  const {db, seasonId} = setup();
  const first = stage(db, seasonId, 'flashscore');
  assert.ok(first.matchId);
  stageSourceMatch(db, {source: 'flashscore', sourceMatchId: 'fs-m1', seasonId, seasonLabel: '2023/24', matchDate: '2023-08-12',
    homeSourceTeamId: 'fs-wol', awaySourceTeamId: 'fs-ars', homeName: 'Wolves', awayName: 'Arsenal', status: 'finished'});
  assert.equal(db.prepare("SELECT match_id AS m FROM football_source_matches WHERE source_match_id = 'fs-m1'").get().m, null);
  assert.throws(() => stageSourceMatch(db, {source: 'flashscore', sourceMatchId: 'fs-m9', seasonId, seasonLabel: '2023/24',
    matchDate: '2023-08-12', homeSourceTeamId: 'a', awaySourceTeamId: 'b', homeName: 'A', awayName: 'B', status: 'abandoned'}), /unknown match status/);
  db.close();
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/football-match-linking.test.js`
Expected: FAIL with `Cannot find module '../server/football-match-linking'`.

- [ ] **Step 3: Implement**

Create `server/football-match-linking.js`:

```js
'use strict';

// Source matches, match dedupe and the one-source-per-match selection that every read relies on.

const crypto = require('node:crypto');
const {shiftDate} = require('./football-normalize');
const {resolve} = require('./football-entities');

const LINES_PRIORITY = Object.freeze(['fbref', 'flashscore', 'statsbomb', 'transfermarkt']);
const LINEUPS_PRIORITY = Object.freeze(['statsbomb', 'flashscore', 'transfermarkt']);
const SCORE_PRIORITY = Object.freeze(['fbref', 'flashscore', 'football-data', 'transfermarkt', 'statsbomb']);
const STATUSES = new Set(['scheduled', 'live', 'finished', 'postponed', 'cancelled']);

function rank(priority, source) {
  const index = priority.indexOf(source);
  return index === -1 ? priority.length : index;
}

function byPriority(priority, rows) {
  return [...rows].sort((a, b) => rank(priority, a.source) - rank(priority, b.source) || String(a.source).localeCompare(String(b.source)));
}

// Upserts one source's view of a match. A re-import keeps the entity link unless the teams changed.
function stageSourceMatch(db, row) {
  if (!STATUSES.has(row.status)) throw new Error(`unknown match status "${row.status}" for ${row.source} ${row.sourceMatchId}`);
  db.prepare(`INSERT INTO football_source_matches (source, source_match_id, match_id, season_id, season_label, match_date,
      kickoff_time, home_source_team_id, away_source_team_id, home_source_team_name, away_source_team_name, neutral_venue,
      home_score, away_score, status, source_url)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source, source_match_id) DO UPDATE SET
      match_id = CASE WHEN football_source_matches.home_source_team_id = excluded.home_source_team_id
        AND football_source_matches.away_source_team_id = excluded.away_source_team_id THEN football_source_matches.match_id ELSE NULL END,
      season_id = excluded.season_id, season_label = excluded.season_label, match_date = excluded.match_date,
      kickoff_time = excluded.kickoff_time, home_source_team_id = excluded.home_source_team_id,
      away_source_team_id = excluded.away_source_team_id, home_source_team_name = excluded.home_source_team_name,
      away_source_team_name = excluded.away_source_team_name, neutral_venue = excluded.neutral_venue,
      home_score = excluded.home_score, away_score = excluded.away_score, status = excluded.status,
      source_url = excluded.source_url`)
    .run(row.source, String(row.sourceMatchId), row.seasonId, row.seasonLabel, row.matchDate, row.kickoffTime ?? null,
      String(row.homeSourceTeamId), String(row.awaySourceTeamId), row.homeName, row.awayName, row.neutralVenue ? 1 : 0,
      row.homeScore ?? null, row.awayScore ?? null, row.status, row.sourceUrl ?? null);
}

function chooseLineupsSource(db, matchId, homeTeamId, awayTeamId) {
  const rows = db.prepare(`SELECT source, team_id AS teamId, SUM(role = 'starter') AS starters, COUNT(*) AS n
    FROM football_lineups WHERE match_id = ? GROUP BY source, team_id`).all(matchId);
  const bySource = new Map();
  for (const row of rows) {
    const entry = bySource.get(row.source) || {source: row.source, home: 0, away: 0, total: 0};
    if (row.teamId === homeTeamId) entry.home = row.starters;
    if (row.teamId === awayTeamId) entry.away = row.starters;
    entry.total += row.n;
    bySource.set(row.source, entry);
  }
  const ranked = byPriority(LINEUPS_PRIORITY, [...bySource.values()]);
  const complete = ranked.find(entry => entry.home === 11 && entry.away === 11);
  if (complete) return complete.source;
  let best = null;
  for (const entry of ranked) if (!best || entry.total > best.total) best = entry;
  return best ? best.source : null;
}

// Re-derives date, status, score and the read sources from every source attached to the match.
function recomputeMatch(db, matchId) {
  const match = db.prepare('SELECT home_team_id AS home, away_team_id AS away FROM football_matches WHERE id = ?').get(matchId);
  if (!match) throw new Error(`no football match ${matchId}`);
  const sources = byPriority(SCORE_PRIORITY, db.prepare(`SELECT source, match_date AS matchDate, kickoff_time AS kickoffTime,
      home_score AS homeScore, away_score AS awayScore, status FROM football_source_matches WHERE match_id = ?`).all(matchId));
  if (!sources.length) throw new Error(`football match ${matchId} has no source match`);
  const primary = sources[0];
  const scored = sources.find(row => row.homeScore !== null && row.awayScore !== null);
  const kickoff = sources.find(row => row.kickoffTime);
  const withLines = new Set(db.prepare('SELECT DISTINCT source FROM football_player_lines WHERE match_id = ?').all(matchId).map(row => row.source));
  const linesSource = LINES_PRIORITY.find(source => withLines.has(source))
    ?? [...withLines].sort()[0] ?? null;
  const status = scored ? (scored.status === 'live' ? 'live' : 'finished') : primary.status;
  db.prepare(`UPDATE football_matches SET match_date = ?, kickoff_time = ?, status = ?, home_score = ?, away_score = ?,
      score_source = ?, lines_source = ?, lineups_source = ? WHERE id = ?`)
    .run(primary.matchDate, kickoff ? kickoff.kickoffTime : null, status,
      scored ? scored.homeScore : null, scored ? scored.awayScore : null, scored ? scored.source : null,
      linesSource, chooseLineupsSource(db, matchId, match.home, match.away), matchId);
}

// Links a staged source match to an entity match, creating one when no other source has it yet.
// Held (match_id stays NULL) when a team is unlinked or several entity matches fit, so nothing is duplicated.
function attachSourceMatch(db, {source, sourceMatchId}) {
  const row = db.prepare(`SELECT match_id AS matchId, season_id AS seasonId, match_date AS matchDate, kickoff_time AS kickoffTime,
      home_source_team_id AS homeSource, away_source_team_id AS awaySource, neutral_venue AS neutral, status
    FROM football_source_matches WHERE source = ? AND source_match_id = ?`).get(source, String(sourceMatchId));
  if (!row) throw new Error(`no staged ${source} match ${sourceMatchId}`);
  if (row.matchId) {
    recomputeMatch(db, row.matchId);
    return {matchId: row.matchId, held: false};
  }
  const home = resolve(db, source, 'team', row.homeSource);
  const away = resolve(db, source, 'team', row.awaySource);
  if (!home || !away) return {matchId: null, held: true, reason: 'team not linked'};
  if (home === away) return {matchId: null, held: true, reason: 'both sides resolve to one team'};
  const {competitionId} = db.prepare('SELECT competition_id AS competitionId FROM football_seasons WHERE id = ?').get(row.seasonId);
  const candidates = db.prepare(`SELECT m.id FROM football_matches m JOIN football_seasons s ON s.id = m.season_id
    WHERE s.competition_id = ? AND m.match_date BETWEEN ? AND ?
      AND ((m.home_team_id = ? AND m.away_team_id = ?)
        OR ((m.neutral_venue = 1 OR ? = 1) AND m.home_team_id = ? AND m.away_team_id = ?))
      AND NOT EXISTS (SELECT 1 FROM football_source_matches x WHERE x.match_id = m.id AND x.source = ?)`)
    .all(competitionId, shiftDate(row.matchDate, -1), shiftDate(row.matchDate, 1), home, away, row.neutral, away, home, source);
  if (candidates.length > 1) return {matchId: null, held: true, reason: 'several entity matches fit'};
  let matchId = candidates.length ? candidates[0].id : null;
  if (!matchId) {
    matchId = `fm_${crypto.randomUUID()}`;
    db.prepare(`INSERT INTO football_matches (id, season_id, match_date, kickoff_time, home_team_id, away_team_id, neutral_venue, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(matchId, row.seasonId, row.matchDate, row.kickoffTime, home, away, row.neutral, row.status);
  }
  db.prepare('UPDATE football_source_matches SET match_id = ? WHERE source = ? AND source_match_id = ?').run(matchId, source, String(sourceMatchId));
  recomputeMatch(db, matchId);
  return {matchId, held: false};
}

function seasonMatchCounts(db, seasonId) {
  const entityMatches = db.prepare('SELECT COUNT(*) AS n FROM football_matches WHERE season_id = ?').get(seasonId).n;
  const bySource = {};
  for (const row of db.prepare(`SELECT source, COUNT(*) AS total, COUNT(match_id) AS attached
    FROM football_source_matches WHERE season_id = ? GROUP BY source`).all(seasonId)) {
    bySource[row.source] = {total: row.total, attached: row.attached, held: row.total - row.attached};
  }
  return {entityMatches, bySource};
}

module.exports = {
  LINES_PRIORITY,
  LINEUPS_PRIORITY,
  SCORE_PRIORITY,
  stageSourceMatch,
  attachSourceMatch,
  recomputeMatch,
  seasonMatchCounts,
};
```

- [ ] **Step 4: Run the test**

Run: `node --disable-warning=ExperimentalWarning --test test/football-match-linking.test.js`
Expected: `ℹ pass 7`, `ℹ fail 0`.

- [ ] **Step 5: Commit** (skipped: not a git repository; tick the box)

### Task 5: Global team linking from the fixture list

**Files:**
- Create: `server/football-team-linking.js`
- Test: `test/football-team-linking.test.js`

**Interfaces:**
- Consumes: `shiftDate`, `teamKey` (Task 2); `resolve`, `mapSourceId`, `createTeam` (Task 3); staged rows from `stageSourceMatch` and entity matches from `attachSourceMatch` (Task 4).
- Produces:
  - `MIN_SUPPORT = 5`, `DOMINANCE = 2`
  - `linkSourceTeams(db, {source, seasonId, country?, now}) -> {linked: {sourceTeamId, entityId, confidence}[], review: {source, seasonId, sourceTeamId, name, reason}[]}`

The test builds a 20-team double round-robin (380 matches, five on Saturday and five on Sunday each week), so same-day fixtures are everywhere. It never passes scores, because FBref blobs carry none.

- [ ] **Step 1: Write the failing test**

Create `test/football-team-linking.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const {ensureCompetition, ensureSeason, resolve} = require('../server/football-entities');
const {stageSourceMatch, attachSourceMatch, seasonMatchCounts} = require('../server/football-match-linking');
const {linkSourceTeams} = require('../server/football-team-linking');
const {shiftDate} = require('../server/football-normalize');

const NOW = '2026-11-28T12:00:00.000Z';
const TEAMS = Array.from({length: 20}, (_, index) => index);

// Circle-method double round-robin: 38 rounds of 10 matches, home and away alternating.
function doubleRoundRobin(teams) {
  const list = [...teams];
  const rounds = [];
  for (let round = 0; round < list.length - 1; round += 1) {
    const pairs = [];
    for (let i = 0; i < list.length / 2; i += 1) {
      const a = list[i];
      const b = list[list.length - 1 - i];
      pairs.push(round % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    list.splice(1, 0, list.pop());
  }
  return [...rounds, ...rounds.map(pairs => pairs.map(([home, away]) => [away, home]))];
}

const SCHEDULE = doubleRoundRobin(TEAMS).flatMap((pairs, round) => pairs.map(([home, away], slot) => ({
  round, slot, home, away,
  // Five matches on Saturday, five on Sunday, so every weekend has same-day fixtures.
  date: shiftDate('2023-08-12', round * 7 + (slot < 5 ? 0 : 1)),
})));

const fbrefName = team => `Team ${String(team).padStart(2, '0')}`;

function importSeason(db, {source, seasonId, fixtures, name, dateShift = () => 0}) {
  for (const fixture of fixtures) {
    stageSourceMatch(db, {
      source, sourceMatchId: `${source}-${fixture.round}-${fixture.slot}`, seasonId, seasonLabel: '2023/24',
      matchDate: shiftDate(fixture.date, dateShift(fixture)),
      homeSourceTeamId: `${source}-${fixture.home}`, awaySourceTeamId: `${source}-${fixture.away}`,
      homeName: name(fixture.home), awayName: name(fixture.away), status: 'finished',
    });
  }
  const result = linkSourceTeams(db, {source, seasonId, country: 'England', now: NOW});
  const held = [];
  for (const fixture of fixtures) {
    const attached = attachSourceMatch(db, {source, sourceMatchId: `${source}-${fixture.round}-${fixture.slot}`});
    if (attached.held) held.push(fixture);
  }
  return {...result, held};
}

function setup() {
  const db = openDb(':memory:');
  const competition = ensureCompetition(db, 'Premier League');
  const seasonId = ensureSeason(db, {competitionId: competition.id, label: '2023/24', format: 'split'});
  importSeason(db, {source: 'fbref', seasonId, fixtures: SCHEDULE, name: fbrefName});
  return {db, seasonId};
}

test('a full season links 20 of 20 teams correctly when 9 names differ and fixtures share days', () => {
  const {db, seasonId} = setup();
  // Odd-numbered clubs get unrelated names, as with "Wolverhampton Wanderers" against "Wolves".
  const flashName = team => (team % 2 === 0 ? fbrefName(team) : `Club ${String(team).padStart(2, '0')} Alt`);
  const result = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName,
    dateShift: fixture => (fixture.slot === 9 ? 1 : 0)});
  assert.equal(result.review.length, 0, JSON.stringify(result.review));
  for (const team of TEAMS) {
    assert.equal(resolve(db, 'flashscore', 'team', `flashscore-${team}`), resolve(db, 'fbref', 'team', `fbref-${team}`), `team ${team}`);
  }
  assert.equal(result.held.length, 0);
  const counts = seasonMatchCounts(db, seasonId);
  assert.equal(counts.entityMatches, 380);
  assert.deepEqual(counts.bySource.flashscore, {total: 380, attached: 380, held: 0});
  db.close();
});

test('a single-team source links its focal club by support and its opponents by name, with no duplicate matches', () => {
  const {db, seasonId} = setup();
  const focal = SCHEDULE.filter(fixture => fixture.home === 4 || fixture.away === 4);
  const result = importSeason(db, {source: 'statsbomb', seasonId, fixtures: focal,
    name: team => (team === 4 ? 'Focal Club' : fbrefName(team))});
  assert.equal(resolve(db, 'statsbomb', 'team', 'statsbomb-4'), resolve(db, 'fbref', 'team', 'fbref-4'));
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'statsbomb-4').confidence, 'anchored');
  assert.equal(result.held.length, 0);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('an opponent that neither support nor name can link goes to review and its matches are held', () => {
  const {db, seasonId} = setup();
  const focal = SCHEDULE.filter(fixture => fixture.home === 4 || fixture.away === 4);
  const result = importSeason(db, {source: 'statsbomb', seasonId, fixtures: focal,
    name: team => (team === 7 ? 'Mystery Athletic' : fbrefName(team))});
  assert.deepEqual(result.review.map(entry => entry.sourceTeamId), ['statsbomb-7']);
  assert.equal(result.held.length, 2);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('with no name seeds at all, nothing is linked wrongly: unlinked teams go to review', () => {
  const {db, seasonId} = setup();
  const result = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: team => `Renamed ${team}`});
  for (const entry of result.linked) {
    const team = Number(entry.sourceTeamId.split('-')[1]);
    assert.equal(entry.entityId, resolve(db, 'fbref', 'team', `fbref-${team}`), `wrong link for ${entry.sourceTeamId}`);
  }
  assert.equal(result.linked.length + result.review.length, 20);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});

test('a season no other source covers links known clubs by name and creates the rest', () => {
  const {db} = setup();
  const competition = ensureCompetition(db, 'Premier League');
  const nextSeason = ensureSeason(db, {competitionId: competition.id, label: '2024/25', format: 'split'});
  const fixtures = [{round: 0, slot: 0, home: 2, away: 99, date: '2024-08-17'}];
  const result = importSeason(db, {source: 'flashscore', seasonId: nextSeason, fixtures,
    name: team => (team === 99 ? 'Brand New FC' : fbrefName(team))});
  assert.equal(resolve(db, 'flashscore', 'team', 'flashscore-2'), resolve(db, 'fbref', 'team', 'fbref-2'));
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'flashscore-2').confidence, 'name');
  assert.equal(result.linked.find(entry => entry.sourceTeamId === 'flashscore-99').confidence, 'exact');
  assert.equal(result.review.length, 0);
  db.close();
});

test('re-running a season is idempotent', () => {
  const {db, seasonId} = setup();
  const flashName = team => (team % 2 === 0 ? fbrefName(team) : `Club ${team}`);
  importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName});
  const before = db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n;
  const again = importSeason(db, {source: 'flashscore', seasonId, fixtures: SCHEDULE, name: flashName});
  assert.equal(again.linked.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_teams').get().n, before);
  assert.equal(seasonMatchCounts(db, seasonId).entityMatches, 380);
  db.close();
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/football-team-linking.test.js`
Expected: FAIL with `Cannot find module '../server/football-team-linking'`.

- [ ] **Step 3: Implement**

Create `server/football-team-linking.js`:

```js
'use strict';

// Links a source's teams for one season to global football_teams entities. Scores are never used:
// FBref blobs have none, and same-day same-score fixtures are common. Evidence is the fixture list itself.
//
// 1. Seed: a team whose normalized name equals exactly one unlinked entity team in the season links by name.
// 2. Support: for each unlinked team A and entity team B, count A's matches that have an entity match within
//    plus or minus one day with B on the same side. "Constrained" passes count only matches whose opponent is
//    already linked and require the counterpart to involve that opponent, which makes support exact.
// 3. Assign one-to-one, highest support first, when support >= 5 and >= 2x the next candidate on either side.
// 4. Leftovers: no counterpart dates at all means no overlap, so a unique global name match links, else a new
//    entity is created. Counterparts present but no accepted link means review; their matches stay held.

const {shiftDate, teamKey} = require('./football-normalize');
const {resolve, mapSourceId, createTeam} = require('./football-entities');

const MIN_SUPPORT = 5;
const DOMINANCE = 2;
const MAX_PASSES = 8;

function loadSourceMatches(db, source, seasonId) {
  return db.prepare(`SELECT match_date AS date, neutral_venue AS neutral,
      home_source_team_id AS home, away_source_team_id AS away,
      home_source_team_name AS homeName, away_source_team_name AS awayName
    FROM football_source_matches WHERE source = ? AND season_id = ?`).all(source, seasonId);
}

// Only matches another source has seen count as evidence; this source's own earlier rows do not.
function loadEntityMatches(db, source, seasonId) {
  return db.prepare(`SELECT m.match_date AS date, m.neutral_venue AS neutral, m.home_team_id AS home, m.away_team_id AS away
    FROM football_matches m WHERE m.season_id = ?
      AND EXISTS (SELECT 1 FROM football_source_matches sm WHERE sm.match_id = m.id AND sm.source <> ?)`).all(seasonId, source);
}

function indexByDate(matches) {
  const index = new Map();
  for (const match of matches) {
    if (!index.has(match.date)) index.set(match.date, []);
    index.get(match.date).push(match);
  }
  return index;
}

function nearby(index, date) {
  return [-1, 0, 1].flatMap(offset => index.get(shiftDate(date, offset)) || []);
}

// Entity teams on A's side of each counterpart, as [mine, theirs] pairs. Neutral venues allow either orientation.
function counterpartSides(sourceMatch, side, entityMatch) {
  const same = side === 'home' ? [entityMatch.home, entityMatch.away] : [entityMatch.away, entityMatch.home];
  if (!(sourceMatch.neutral || entityMatch.neutral)) return [same];
  return [same, [same[1], same[0]]];
}

function supportFor(teamId, matches, index, mapped, constrained) {
  const support = new Map();
  for (const match of matches) {
    const side = match.home === teamId ? 'home' : 'away';
    const opponentEntity = mapped.get(side === 'home' ? match.away : match.home);
    if (constrained && !opponentEntity) continue;
    const candidates = new Set();
    for (const entityMatch of nearby(index, match.date)) {
      for (const [mine, theirs] of counterpartSides(match, side, entityMatch)) {
        if (constrained && theirs !== opponentEntity) continue;
        candidates.add(mine);
      }
    }
    if (constrained && candidates.size !== 1) continue;
    for (const candidate of candidates) support.set(candidate, (support.get(candidate) || 0) + 1);
  }
  return support;
}

function assign(supports, usedEntities) {
  const pairs = [];
  for (const [a, row] of supports) for (const [b, n] of row) if (!usedEntities.has(b)) pairs.push({a, b, n});
  pairs.sort((x, y) => y.n - x.n || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
  const bestOther = (key, exclude, pick) => pairs.reduce((max, p) => (pick(p) === key && p !== exclude ? Math.max(max, p.n) : max), 0);
  const takenA = new Set();
  const takenB = new Set();
  const accepted = [];
  for (const pair of pairs) {
    if (takenA.has(pair.a) || takenB.has(pair.b) || pair.n < MIN_SUPPORT) continue;
    if (pair.n < DOMINANCE * bestOther(pair.a, pair, p => p.a)) continue;
    if (pair.n < DOMINANCE * bestOther(pair.b, pair, p => p.b)) continue;
    takenA.add(pair.a);
    takenB.add(pair.b);
    accepted.push(pair);
  }
  return accepted;
}

function entityTeams(db) {
  return db.prepare('SELECT id, name, country FROM football_teams').all();
}

function uniqueByKey(teams, name, {country = null, exclude = new Set()} = {}) {
  const key = teamKey(name);
  if (!key) return null;
  const hits = teams.filter(team => !exclude.has(team.id) && teamKey(team.name) === key
    && (!country || !team.country || team.country === country));
  return hits.length === 1 ? hits[0].id : null;
}

function linkSourceTeams(db, {source, seasonId, country = null, now}) {
  const sourceMatches = loadSourceMatches(db, source, seasonId);
  const names = new Map();
  const matchesByTeam = new Map();
  for (const match of sourceMatches) {
    for (const [team, name] of [[match.home, match.homeName], [match.away, match.awayName]]) {
      names.set(team, name);
      if (!matchesByTeam.has(team)) matchesByTeam.set(team, []);
      matchesByTeam.get(team).push(match);
    }
  }
  const mapped = new Map();
  for (const team of matchesByTeam.keys()) {
    const entity = resolve(db, source, 'team', team);
    if (entity) mapped.set(team, entity);
  }
  const usedEntities = new Set(mapped.values());
  const linked = [];
  const review = [];
  const link = (team, entityId, confidence) => {
    mapSourceId(db, {source, kind: 'team', sourceId: team, entityId, confidence, sourceName: names.get(team), now});
    mapped.set(team, entityId);
    usedEntities.add(entityId);
    linked.push({sourceTeamId: team, entityId, confidence});
  };
  const unmapped = () => [...matchesByTeam.keys()].filter(team => !mapped.has(team)).sort();

  const entityMatches = loadEntityMatches(db, source, seasonId);
  const index = indexByDate(entityMatches);
  if (entityMatches.length) {
    const seasonTeamIds = new Set(entityMatches.flatMap(match => [match.home, match.away]));
    const seasonTeams = entityTeams(db).filter(team => seasonTeamIds.has(team.id));
    for (const team of unmapped()) {
      const hit = uniqueByKey(seasonTeams, names.get(team), {exclude: usedEntities});
      if (hit) link(team, hit, 'name');
    }
    let constrained = true;
    for (let pass = 0; pass < MAX_PASSES && unmapped().length; pass += 1) {
      const supports = new Map(unmapped().map(team => [team, supportFor(team, matchesByTeam.get(team), index, mapped, constrained)]));
      const accepted = assign(supports, usedEntities);
      for (const pair of accepted) link(pair.a, pair.b, 'anchored');
      if (accepted.length) constrained = true;
      else if (constrained) constrained = false;
      else break;
    }
  }

  const allTeams = entityTeams(db);
  for (const team of unmapped()) {
    const hasEvidence = matchesByTeam.get(team).some(match => nearby(index, match.date).length > 0);
    const byName = uniqueByKey(allTeams, names.get(team), {country, exclude: usedEntities});
    if (byName) link(team, byName, 'name');
    else if (!hasEvidence) link(team, createTeam(db, {name: names.get(team), country}), 'exact');
    else review.push({source, seasonId, sourceTeamId: team, name: names.get(team), reason: 'no unique link in a season another source covers'});
  }
  return {linked, review};
}

module.exports = {MIN_SUPPORT, DOMINANCE, linkSourceTeams};
```

- [ ] **Step 4: Run the test**

Run: `node --disable-warning=ExperimentalWarning --test test/football-team-linking.test.js`
Expected: `ℹ pass 6`, `ℹ fail 0` (about 0.6 seconds).

- [ ] **Step 5: Commit** (skipped: not a git repository; tick the box)

### Task 6: Season importer and the facade

**Files:**
- Create: `server/football-import.js`
- Create: `server/football-linking.js`
- Test: `test/football-import.test.js`

**Interfaces:**
- Consumes: everything from Tasks 2 to 5.
- Produces (`server/football-import.js`):
  - `STAT_COLUMNS` (23 stat column names, in table order)
  - `transaction(db, fn) -> result` (`BEGIN IMMEDIATE` ... `COMMIT`, `ROLLBACK` on error)
  - `startRun(db, {source, competitionId?, seasonLabel?, now}) -> number`
  - `finishRun(db, runId, {status: 'succeeded'|'failed'|'stopped', matchesWritten?, linesWritten?, lineupsWritten?, lastSourceMatchId?, warnings?, now}) -> void`
  - `writeLines(db, {source, matchId, lines, now}) -> number`; each line is `{sourcePlayerId, sourceTeamId, name, birthDate?, position?, minutes, ageDays?, stats: {<STAT_COLUMNS key>: number}}`
  - `writeLineups(db, {source, matchId, lineups, now}) -> number`; each entry is `{sourcePlayerId, sourceTeamId, name, birthDate?, role}`
  - `applyTeamLinkOverrides(db, overrides, now) -> void`
  - `importSourceSeason(db, input, {now}) -> {seasonId, competitionId, seasonLabel, matchesWritten, linesWritten, lineupsWritten, held: {sourceMatchId, reason}[], teamReview: object[]}`
- Produces (`server/football-linking.js`, the facade later plans require): `normalizeSeason`, `competitionId`, `birthDateFromAge`, `ageDaysFromAge`, `fbrefPlayerKey`, `FOOTBALL_ID_FLOOR`, `resolve`, `mergePlayers`, `splitSourcePlayer`, `orphanReport`, `LINES_PRIORITY`, `LINEUPS_PRIORITY`, `SCORE_PRIORITY`, `seasonMatchCounts`, `recomputeMatch`, `linkSourceTeams`, `STAT_COLUMNS`, `startRun`, `finishRun`, `importSourceSeason`.

`importSourceSeason` input shape:

```js
{
  source: 'flashscore',              // one of the source names in Task 4
  competition: 'Premier League',     // any name or alias in COMPETITIONS
  seasonLabel: '2026/27',            // the source's own label; normalized per source
  teamLinkOverrides: [],             // optional reviewer decisions
  matches: [{
    sourceMatchId: 'abc', date: '2026-08-21', kickoffTime: '20:00', status: 'finished', neutralVenue: false,
    sourceUrl: 'https://...',
    home: {sourceTeamId: 't1', name: 'Arsenal', score: 2},
    away: {sourceTeamId: 't2', name: 'Wolves', score: 1},
    lines: [{sourcePlayerId: 'p1', sourceTeamId: 't1', name: 'Saka Bukayo', minutes: 90, stats: {goals: 1, xg: 0.62}}],
    lineups: [{sourcePlayerId: 'p1', sourceTeamId: 't1', name: 'Saka Bukayo', role: 'starter'}],
  }],
}
```

The whole season is one transaction: an error anywhere (an unknown stat key, a bad status) leaves the database unchanged.

- [ ] **Step 1: Write the failing test**

Create `test/football-import.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {openDb} = require('../server/db');
const linking = require('../server/football-linking');

const NOW = () => '2026-11-28T12:00:00.000Z';

function fixtures(source, {names, withLines = false, dateShift = 0}) {
  const pairs = [['ars', 'wol', '2023-08-12', 2, 1], ['che', 'ars', '2023-08-19', 0, 0], ['wol', 'che', '2023-08-26', 1, 3],
    ['wol', 'ars', '2024-01-13', 1, 1], ['ars', 'che', '2024-02-03', 3, 0], ['che', 'wol', '2024-03-09', 2, 2]];
  return pairs.map(([home, away, date, homeScore, awayScore], index) => {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + dateShift);
    return {
      sourceMatchId: `${source}-${index}`,
      date: day.toISOString().slice(0, 10),
      status: 'finished',
      home: {sourceTeamId: `${source}-${home}`, name: names[home], score: source === 'fbref' ? undefined : homeScore},
      away: {sourceTeamId: `${source}-${away}`, name: names[away], score: source === 'fbref' ? undefined : awayScore},
      lines: withLines ? [
        {sourcePlayerId: `${source}-p-${home}`, sourceTeamId: `${source}-${home}`, name: `Captain ${home}`, minutes: 90, stats: {goals: homeScore, xg: 1.25, shots: 3}},
        {sourcePlayerId: `${source}-p-${away}`, sourceTeamId: `${source}-${away}`, name: `Captain ${away}`, minutes: 90, stats: {goals: awayScore}},
      ] : undefined,
    };
  });
}

const FBREF_NAMES = {ars: 'Arsenal', wol: 'Wolverhampton Wanderers', che: 'Chelsea'};
const FLASH_NAMES = {ars: 'Arsenal', wol: 'Wolves', che: 'Chelsea'};

test('two sources for one season give one match per fixture, FBref lines, and the official score', () => {
  const db = openDb(':memory:');
  const fbref = linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024',
    matches: fixtures('fbref', {names: FBREF_NAMES, withLines: true})}, {now: NOW});
  assert.equal(fbref.seasonLabel, '2023/24');
  assert.equal(fbref.seasonId, linking.FOOTBALL_ID_FLOOR + 1);
  // Flashscore names Wolves differently and there are only 6 fixtures (below the support threshold), so the
  // reviewer override supplies the link, exactly as the review file would.
  const flash = linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2023/24',
    matches: fixtures('flashscore', {names: FLASH_NAMES, dateShift: 1}),
    teamLinkOverrides: [{source: 'flashscore', sourceTeamId: 'flashscore-wol', sameAs: {source: 'fbref', sourceTeamId: 'fbref-wol'}}]}, {now: NOW});
  assert.equal(flash.seasonId, fbref.seasonId);
  assert.deepEqual(flash.held, []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 6);
  const opener = db.prepare(`SELECT m.home_score AS h, m.away_score AS a, m.score_source AS s, m.lines_source AS l, m.match_date AS d
    FROM football_matches m JOIN football_teams t ON t.id = m.home_team_id WHERE t.name = 'Arsenal' ORDER BY m.match_date LIMIT 1`).get();
  assert.deepEqual({...opener}, {h: 2, a: 1, s: 'flashscore', l: 'fbref', d: '2023-08-12'});
  const xg = db.prepare("SELECT xg, passes FROM football_player_lines WHERE source = 'fbref' AND source_player_id = 'fbref-p-ars' LIMIT 1").get();
  assert.deepEqual({...xg}, {xg: 1.25, passes: null});
  const season = db.prepare('SELECT start_date AS s, end_date AS e FROM football_seasons WHERE id = ?').get(fbref.seasonId);
  assert.deepEqual({...season}, {s: '2023-08-12', e: '2024-03-10'});
  assert.equal(linking.orphanReport(db).ok, true);
  db.close();
});

test('re-importing a season replaces that source lines without duplicating players or matches', () => {
  const db = openDb(':memory:');
  const input = {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches: fixtures('fbref', {names: FBREF_NAMES, withLines: true})};
  linking.importSourceSeason(db, input, {now: NOW});
  const counts = () => db.prepare(`SELECT (SELECT COUNT(*) FROM football_matches) AS m, (SELECT COUNT(*) FROM football_players) AS p,
    (SELECT COUNT(*) FROM football_player_lines) AS l`).get();
  const before = {...counts()};
  linking.importSourceSeason(db, input, {now: NOW});
  assert.deepEqual({...counts()}, before);
  db.close();
});

test('an unknown stat key fails the whole season and leaves nothing behind', () => {
  const db = openDb(':memory:');
  const matches = fixtures('fbref', {names: FBREF_NAMES, withLines: true});
  matches[5].lines[0].stats.sotf = 4;
  assert.throws(() => linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches}, {now: NOW}),
    /unknown football stat sotf from fbref/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_seasons').get().n, 0);
  db.close();
});

test('matches with an unlinked team are reported as held, and their lines are not written', () => {
  const db = openDb(':memory:');
  linking.importSourceSeason(db, {source: 'fbref', competition: 'Premier League', seasonLabel: '2024', matches: fixtures('fbref', {names: FBREF_NAMES})}, {now: NOW});
  const flash = linking.importSourceSeason(db, {source: 'flashscore', competition: 'Premier League', seasonLabel: '2023/24',
    matches: fixtures('flashscore', {names: FLASH_NAMES, withLines: true})}, {now: NOW});
  assert.equal(flash.held.length, 4);
  assert.deepEqual(flash.teamReview.map(entry => entry.sourceTeamId), ['flashscore-wol']);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM football_player_lines WHERE source = 'flashscore'").get().n, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM football_matches').get().n, 6);
  db.close();
});

test('import runs record start, finish and resume point', () => {
  const db = openDb(':memory:');
  const runId = linking.startRun(db, {source: 'flashscore', competitionId: 'premier-league', seasonLabel: '2025/26', now: NOW});
  linking.finishRun(db, runId, {status: 'stopped', matchesWritten: 12, lastSourceMatchId: 'fs-123', warnings: ['HTTP 429'], now: NOW});
  const run = db.prepare('SELECT status, matches_written AS m, last_source_match_id AS last, warnings_json AS w FROM football_import_runs WHERE id = ?').get(runId);
  assert.deepEqual({...run}, {status: 'stopped', m: 12, last: 'fs-123', w: '["HTTP 429"]'});
  assert.throws(() => linking.finishRun(db, runId, {status: 'done', now: NOW}), /invalid final run status/);
  db.close();
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `node --disable-warning=ExperimentalWarning --test test/football-import.test.js`
Expected: FAIL with `Cannot find module '../server/football-linking'`.

- [ ] **Step 3: Implement the importer**

Create `server/football-import.js`:

```js
'use strict';

// The one write path for football data. Importers hand over one source season at a time; this module
// normalizes it, links teams, attaches matches, and writes lines and lineups in one transaction.

const {normalizeSeason} = require('./football-normalize');
const {
  stamp, ensureCompetition, ensureSeason, refreshSeasonDates, resolve, mapSourceId, resolveOrCreatePlayer,
} = require('./football-entities');
const {stageSourceMatch, attachSourceMatch, recomputeMatch} = require('./football-match-linking');
const {linkSourceTeams} = require('./football-team-linking');

const STAT_COLUMNS = Object.freeze([
  'goals', 'own_goals', 'assists', 'shots', 'shots_on_target', 'shots_outside_box', 'key_passes', 'passes',
  'passes_completed', 'tackles', 'interceptions', 'aerials_attempted', 'aerials_won', 'fouls', 'offsides',
  'yellow_cards', 'red_cards', 'xg', 'xa', 'shots_on_target_faced', 'xgot_faced', 'saves', 'rating',
]);
const STAT_SET = new Set(STAT_COLUMNS);
const ROLES = new Set(['starter', 'sub_used', 'sub_unused']);

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function startRun(db, {source, competitionId = null, seasonLabel = null, now}) {
  return Number(db.prepare(`INSERT INTO football_import_runs (source, competition_id, season_label, started_at, status)
    VALUES (?, ?, ?, ?, 'running')`).run(source, competitionId, seasonLabel, stamp(now)).lastInsertRowid);
}

function finishRun(db, runId, {status, matchesWritten = 0, linesWritten = 0, lineupsWritten = 0, lastSourceMatchId = null, warnings = [], now}) {
  if (!['succeeded', 'failed', 'stopped'].includes(status)) throw new Error(`invalid final run status "${status}"`);
  db.prepare(`UPDATE football_import_runs SET finished_at = ?, status = ?, matches_written = ?, lines_written = ?,
      lineups_written = ?, last_source_match_id = ?, warnings_json = ? WHERE id = ?`)
    .run(stamp(now), status, matchesWritten, linesWritten, lineupsWritten, lastSourceMatchId, JSON.stringify(warnings), runId);
}

function teamFor(db, source, sourceTeamId) {
  const teamId = resolve(db, source, 'team', sourceTeamId);
  if (!teamId) throw new Error(`${source} team ${sourceTeamId} is not linked`);
  return teamId;
}

// Replaces this source's lines for the match. Unknown stat keys fail loudly; missing keys stay NULL.
function writeLines(db, {source, matchId, lines, now}) {
  db.prepare('DELETE FROM football_player_lines WHERE match_id = ? AND source = ?').run(matchId, source);
  const columns = ['match_id', 'source', 'source_player_id', 'player_id', 'source_team_id', 'team_id', 'position', 'minutes', 'age_days', ...STAT_COLUMNS];
  const insert = db.prepare(`INSERT INTO football_player_lines (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  for (const line of lines) {
    const unknown = Object.keys(line.stats || {}).filter(key => !STAT_SET.has(key));
    if (unknown.length) throw new Error(`unknown football stat ${unknown.join(', ')} from ${source}`);
    if (!Number.isFinite(line.minutes) || line.minutes < 0) throw new Error(`${source} line for ${line.sourcePlayerId} has no valid minutes`);
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: line.sourcePlayerId, name: line.name, birthDate: line.birthDate ?? null, now});
    insert.run(matchId, source, String(line.sourcePlayerId), playerId, String(line.sourceTeamId), teamFor(db, source, line.sourceTeamId),
      line.position ?? null, line.minutes, line.ageDays ?? null, ...STAT_COLUMNS.map(key => line.stats?.[key] ?? null));
  }
  recomputeMatch(db, matchId);
  return lines.length;
}

function writeLineups(db, {source, matchId, lineups, now}) {
  db.prepare('DELETE FROM football_lineups WHERE match_id = ? AND source = ?').run(matchId, source);
  const insert = db.prepare(`INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const entry of lineups) {
    if (!ROLES.has(entry.role)) throw new Error(`unknown lineup role "${entry.role}" from ${source}`);
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: entry.sourcePlayerId, name: entry.name, birthDate: entry.birthDate ?? null, now});
    insert.run(matchId, source, String(entry.sourcePlayerId), playerId, String(entry.sourceTeamId), teamFor(db, source, entry.sourceTeamId), entry.role);
  }
  recomputeMatch(db, matchId);
  return lineups.length;
}

// Reviewer decisions: {source, sourceTeamId, sameAs: {source, sourceTeamId}} links a team to the entity the other id holds.
function applyTeamLinkOverrides(db, overrides = [], now) {
  for (const override of overrides) {
    const entityId = resolve(db, override.sameAs.source, 'team', override.sameAs.sourceTeamId);
    if (!entityId) throw new Error(`override target ${override.sameAs.source} team ${override.sameAs.sourceTeamId} is not linked`);
    mapSourceId(db, {source: override.source, kind: 'team', sourceId: override.sourceTeamId, entityId, confidence: 'manual', now});
  }
}

function validateMatch(match, source) {
  for (const key of ['sourceMatchId', 'date', 'status']) {
    if (match[key] === undefined || match[key] === null || match[key] === '') throw new Error(`${source} match is missing ${key}`);
  }
  for (const side of ['home', 'away']) {
    if (!match[side] || !match[side].sourceTeamId || !match[side].name) throw new Error(`${source} match ${match.sourceMatchId} is missing its ${side} team`);
  }
}

// input: {source, competition, seasonLabel, matches: [{sourceMatchId, date, kickoffTime?, status, neutralVenue?, sourceUrl?,
//   home: {sourceTeamId, name, score?}, away: {...}, lines?: [...], lineups?: [...]}], teamLinkOverrides?: [...]}
function importSourceSeason(db, input, {now = () => new Date().toISOString()} = {}) {
  const {source, matches} = input;
  if (!source || !Array.isArray(matches)) throw new Error('importSourceSeason needs a source and a matches array');
  matches.forEach(match => validateMatch(match, source));
  return transaction(db, () => {
    const competition = ensureCompetition(db, input.competition);
    const season = normalizeSeason({source, competitionId: competition.id, label: input.seasonLabel});
    const seasonId = ensureSeason(db, {competitionId: competition.id, label: season.label, format: season.format});
    applyTeamLinkOverrides(db, input.teamLinkOverrides, now);
    for (const match of matches) {
      stageSourceMatch(db, {
        source, sourceMatchId: match.sourceMatchId, seasonId, seasonLabel: String(input.seasonLabel), matchDate: match.date,
        kickoffTime: match.kickoffTime, homeSourceTeamId: match.home.sourceTeamId, awaySourceTeamId: match.away.sourceTeamId,
        homeName: match.home.name, awayName: match.away.name, neutralVenue: match.neutralVenue,
        homeScore: match.home.score, awayScore: match.away.score, status: match.status, sourceUrl: match.sourceUrl,
      });
    }
    const teams = linkSourceTeams(db, {source, seasonId, country: competition.country, now});
    const held = [];
    let matchesWritten = 0;
    let linesWritten = 0;
    let lineupsWritten = 0;
    for (const match of matches) {
      const attached = attachSourceMatch(db, {source, sourceMatchId: match.sourceMatchId});
      if (attached.held) {
        held.push({sourceMatchId: match.sourceMatchId, reason: attached.reason});
        continue;
      }
      matchesWritten += 1;
      if (match.lines) linesWritten += writeLines(db, {source, matchId: attached.matchId, lines: match.lines, now});
      if (match.lineups) lineupsWritten += writeLineups(db, {source, matchId: attached.matchId, lineups: match.lineups, now});
    }
    refreshSeasonDates(db, seasonId);
    return {seasonId, competitionId: competition.id, seasonLabel: season.label, matchesWritten, linesWritten, lineupsWritten, held, teamReview: teams.review};
  });
}

module.exports = {
  STAT_COLUMNS,
  transaction,
  startRun,
  finishRun,
  writeLines,
  writeLineups,
  applyTeamLinkOverrides,
  importSourceSeason,
};
```

- [ ] **Step 4: Implement the facade**

Create `server/football-linking.js`:

```js
'use strict';

// Public face of the football linking library (spec: server/football-linking.js). Importers and the store
// require this module; the focused modules behind it can change without touching callers.

const normalize = require('./football-normalize');
const entities = require('./football-entities');
const matching = require('./football-match-linking');
const teamLinking = require('./football-team-linking');
const footballImport = require('./football-import');

module.exports = {
  normalizeSeason: normalize.normalizeSeason,
  competitionId: normalize.competitionId,
  birthDateFromAge: normalize.birthDateFromAge,
  ageDaysFromAge: normalize.ageDaysFromAge,
  fbrefPlayerKey: normalize.fbrefPlayerKey,
  FOOTBALL_ID_FLOOR: entities.FOOTBALL_ID_FLOOR,
  resolve: entities.resolve,
  mergePlayers: entities.mergePlayers,
  splitSourcePlayer: entities.splitSourcePlayer,
  orphanReport: entities.orphanReport,
  LINES_PRIORITY: matching.LINES_PRIORITY,
  LINEUPS_PRIORITY: matching.LINEUPS_PRIORITY,
  SCORE_PRIORITY: matching.SCORE_PRIORITY,
  seasonMatchCounts: matching.seasonMatchCounts,
  recomputeMatch: matching.recomputeMatch,
  linkSourceTeams: teamLinking.linkSourceTeams,
  STAT_COLUMNS: footballImport.STAT_COLUMNS,
  startRun: footballImport.startRun,
  finishRun: footballImport.finishRun,
  importSourceSeason: footballImport.importSourceSeason,
};
```

- [ ] **Step 5: Run the test**

Run: `node --disable-warning=ExperimentalWarning --test test/football-import.test.js`
Expected: `ℹ pass 5`, `ℹ fail 0`.

- [ ] **Step 6: Commit** (skipped: not a git repository; tick the box)

### Task 7: Whole-plan verification

**Files:** none changed.

- [ ] **Step 1: Run every football test and the migration test together**

Run: `node --disable-warning=ExperimentalWarning --test test/football-schema.test.js test/football-normalize.test.js test/football-entities.test.js test/football-match-linking.test.js test/football-team-linking.test.js test/football-import.test.js test/migrations.test.js`
Expected: `ℹ pass 40`, `ℹ fail 0`. (A `test/football-*.test.js` glob would also pick up the existing `test/football-matches.test.js`.)

- [ ] **Step 2: Run the full suite**

Run: `npm test`
Expected: `ℹ fail 0`. (When this plan was written the suite had 565 tests with these files added, all passing.)

- [ ] **Step 3: Run the budget check**

Run: `npm run architecture:check`
Expected: last line `ARCHITECTURE CHECK: PASS (... source files within budget)`.

- [ ] **Step 4: Confirm nothing outside the file list changed**

Every created or modified file is in the File structure table. `server/db.js`, `server/index.js`, `server/football-matches.js` and all basketball files are untouched.

- [ ] **Step 5: Confirm production data is untouched**

This plan adds a migration. The next time anything opens `data/app.db` (the server, an importer), `openDb` applies it and first writes an automatic backup to `data/backups/` (about 400 MB; `server/db.js:73`). Check free disk space (at least 2 GB) before starting the server after this plan lands.

## Self-review against the spec

**Covered by this plan:** Phase 1 schema and indexes; `football_blob_migrations` table (used in 1b and 1c); migration-uniqueness test; normalization (season conventions including J1 2026, competition aliases, FBref birth dates and player keys, stop tokens); resolve before write; global team linking with held matches and validation counts; match dedupe (same competition, teams, plus or minus one day, never within one source, swapped only for neutral venues); one source per match for lines, lineups and score; merge rules and reversible merges; orphan check; import runs with a resume point; idempotent re-runs.

**Deliberately left to later plans:** provider unknown-versus-zero changes and parity reports (1b); season aggregates, history blocks, routes, redirects and frontend fixes (1c); cross-source player rules `birth_date`, `anchored`, `name`, and the review file (2); Phase 2 tables `football_match_team_stats`, `football_match_odds`, `football_player_status_snapshots` (2, own migration); cleanup (3).

**Placeholder scan:** no TBD, TODO or "similar to"; every code step shows the full file.

**Type consistency:** `importSourceSeason`, `attachSourceMatch`, `linkSourceTeams`, `resolveOrCreatePlayer` and the priority constants have one spelling across tasks and the facade; the facade exports only names defined in Tasks 2 to 6.
