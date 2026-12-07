# Football Data Consolidation and Acquisition Design

**Date:** 2026-11-28
**Status:** Revision 2, after review round 1 (three independent passes: invariant pass, code-claim check, design review). Awaiting written-spec review.
**Scope:** Football only. Basketball tables, blobs and prediction code are out of scope.
**Follow-on:** A separate spec covers football predictions (team goals model, player props) once these tables exist.

## Goal

Move every football dataset out of JSON blobs in `historical_datasets` into football-native SQLite tables, link teams and players across sources, add the free data we do not have yet, then delete what is no longer needed.

## Non-goals

- No prediction model, ledger rows or new screens. Existing football screens keep working; three small frontend fixes are in scope (listed under Cutover).
- No changes to basketball tables (`games`, `player_game_lines`, `canonical_players`, `canonical_teams`), basketball blobs, or `server/identity.js`.
- No automated requests to football-data.co.uk.
- No use of pannadata's current Opta feed (unlicensed scrape of Stats Perform's API).

## Governing invariants

Every task in the implementation plans is checked against all of these together, not only against its own acceptance criteria.

1. **No football dataset disappears from a screen before its replacement is visible.** A blob leaves the listings only when the season that replaces it is live and has passed parity.
2. **Each real match is one `football_matches` row, and each player's line in it is counted once.** Lines from several sources may be stored, but reads use exactly one source per match.
3. **Each real team and player is one entity that every writer resolves to**, including later daily refreshes. No writer creates an entity without first looking up the source id.
4. **NULL means not measured; 0 means measured zero.** Applies to migrated data and to every provider's new writes.
5. **No stored source data (blobs, raw parquet, backups) is deleted before its replacement passes a parity check run immediately before deletion, and the user confirms that step at the time.** Merging player rows inside the new tables is not deletion: every line keeps its source player and team id, so merges can be undone.
6. **Basketball behavior is unchanged.** Shared modules (`server/index.js`, `server/db.js`, `/api/history`) branch on sport or id range before any football logic runs; basketball responses are byte-identical.
7. **New bulk network runs (backfill, re-imports, downloads) run at concurrency 1 and stop on HTTP 403 or 429.** The existing daily Flashscore refresh keeps its current request volume but also stops on 403 or 429. Provider code changes that make this true are part of the spec. football-data.co.uk is manual only.
8. **Every import, including the migration, is idempotent** and safe to re-run after Phase 2 merges.

### Allowed transformations

Table-backed responses equal blob-backed responses except for these, which parity and endpoint tests must account for explicitly:

- Season labels normalized (FBref `"2024"` becomes `2023/24`; StatsBomb `"2023/2024"` becomes `2023/24`; J1 League `"2026"` becomes `2026/27`).
- Competition names normalized (`1. Bundesliga` becomes `Bundesliga`).
- Datasets for the same competition-season from several sources become one season.
- FBref match scores become official scores from FBref metadata (today they are summed from player goals, which misses own goals).
- `sotf` is split into `shots_on_target_faced` (FBref) and `xgot_faced` (Flashscore); StatsBomb's value is dropped (it counts all shots faced, not shots on target).
- StatsBomb aerial duel counts become NULL (`awon` can never be non-zero today; `awatt` counts only aerials lost).
- Fields a source did not measure become NULL instead of 0.
- FBref players that were split across two ids are merged; FBref ids shared by two different people are split.
- xG round-trips through goals and back to the x10 history format with a tolerance of 0.001.
- Ids change (season ids replace blob ids).

## Current state (verified 2026-11-28)

### Stored football data

163 football blobs (222.3 MB) inside `data/app.db` (393.5 MB, plus a 23 MB WAL). No football rows exist in `games`, `player_game_lines`, `canonical_players` or the prediction tables.

| Source | Blobs | Seasons (normalized) | Player match lines | Notes |
|---|---|---|---|---|
| `fbref-pannadata` | 20 | Big 5, 2020/21 to 2023/24 | 219,529 over 7,230 matches | No score, no status, no rating in the blob. |
| `flashscore-football` (current) | 22 | 22 competitions, 2026/27 or calendar 2026 | 118,141 | 91.5% rated; 2,744 scheduled fixtures. |
| `flashscore-football` (past) | 100 | 2021/22 to 2025/26 (calendar 2021 to 2025) | 0 | Scores only; backfill ran without `--player-stats`. |
| `fbref-worldfootballR` | 10 | Big 5, 2024/25 (180 to 239 matches) and 2025/26 (27 to 41) | 0 | Season totals only. Superseded by the local parquet (below). |
| `statsbomb-open-data` | 11 | World Cup 2018, 2022; Euro 2020, 2024; Copa America 2024; AFCON 2023; La Liga 2019/20 (33 matches), 2020/21 (35); Ligue 1 2021/22 (26), 2022/23 (32); Bundesliga 2023/24 (34) | 0 | Season totals only. The five league seasons are single-team subsets (Barcelona, PSG, Leverkusen). |

A sixth store: the legacy `players`, `teams` and `player_splits` tables hold an API-Football 2024/25 pull (432 players, 20 teams, 66 of 380 matches, synced 2026-11-20) behind `/api/dataset?sport=football`.

### The local FBref parquet holds more than was imported

`data/fbref-pannadata/` (236 MB) holds the frozen pannadata FBref release: about 54 MB of parquet (`summary`, `keeper`, `misc`, `passing`, `defense`, `metadata`) and 183 MB of CSVs that `scripts/export-pannadata-fbref.sh` wrote from it. The export loop only covers end years 2021 to 2024 (`scripts/export-pannadata-fbref.sh:31`), but the parquet also holds:

- **Big 5 2024/25, complete** (380 or 308 matches per league, xG on every line).
- **Big 5 2025/26 up to 4 to 12 January 2026** (141 to 207 matches per league), where FBref's Opta data stopped.
- **Champions League and Europa League** 2017/18 to 2025/26 (2025/26 up to 10 and 11 December 2025), with xG.
- Domestic cups and international tournaments without xG.
- `metadata.parquet`: official `home_score`/`away_score`, FBref `home_team_id`/`away_team_id`, `kickoff_time`, formations, referee.
- `og` (own goals) and `age` in `years-days` format on 452,143 of 452,168 Big 5 rows, so every player's birth date is exact (for example `19-014` on 2020-09-19 gives 2001-09-05).
- No player ids: `fbref_id` is the match id.

### Known data defects

- **FBref player ids are unstable in the blobs.** `server/providers/fbref.js:240` builds the id from `Player_Href` or, when missing, `country|Player`. In Premier League 2023/24, 968 ids cover 570 names (398 names have two ids, alternating by match). 11 ids are shared by two different people at different clubs (for example `Nacho` twice in La Liga 2020/21 match `fbref-match-b4f97bf32776e960`, `Fernando` twice in 2022/23 match `fbref-match-975f4c0117de9896`).
- **Missing stats are stored as 0** by FBref `count()` (`server/providers/fbref.js:53-56`), Flashscore `countValue` (`server/providers/flashscore-football.js:87-91`) and StatsBomb `emptyStats` (`server/providers/statsbomb.js:52-57`). 53 FBref lines with no misc table row show 0 fouls, passes and tackles at 66 to 86 minutes.
- **`sotf` means three things:** shots on target faced (FBref `SoTA`, `server/providers/fbref.js:188`), all shots faced (StatsBomb `Shot Faced` events, `server/providers/statsbomb.js:102`; five keepers have more saves than `sotf`), xG on target faced (Flashscore, `server/providers/flashscore-football.js:239`).
- **StatsBomb aerials:** `awon` only increments on a duel type containing "Won" (`server/providers/statsbomb.js:90-92`), which StatsBomb's aerial duel type never contains, so `awon` is 0 for all 4,958 players and `awatt` counts aerials lost.
- **StatsBomb counts penalty-shootout events** (no period filter in its event loop).
- **Season labels mix conventions** (FBref end year, StatsBomb `YYYY/YYYY`, Flashscore `YYYY/YY` and `YYYY`, Transfermarkt start year). **J1 League changed format**: blobs 2021 to 2025 run February to December, the `"2026"` blob runs 2026-08-07 to 2027-06-06. Chinese Super League 2021 runs to 2022-01-12.
- **Team names differ by source** (9 of 20 Premier League 2023/24 names differ between FBref and Flashscore). **Player names differ** (Flashscore writes surname first; 6 of 570 exact matches).
- **Lineup data is discarded.** `server/providers/flashscore-football.js:209` skips players with no stat entries and `:213` skips players with zero minutes, so unused substitutes are lost; no starter flag is kept.
- **xG is stored x10** (`xgT`, `xaT`) by FBref, Flashscore and StatsBomb (StatsBomb always writes `xaT: null`), divided back in `server/football-matches.js:16`.
- **Frontend season labels:** `historySeasonLabel` (`public/app/core.js:565-569`) turns any 4-digit season into `YY/YY` (FBref end-year convention), so calendar seasons already display wrong (MLS `2026` shows `25/26`). Used by `public/app/match.js` and `public/app/history.js`.

### Code that reads football blobs

- `server/index.js` routes `/api/football/match-datasets`, `/api/football/matches`, `/api/football/matches/:id`, `/api/history` (listing and `?id=`), `/api/history/compare` (via `compactHistorySnapshot`, `server/index.js:115`).
- `server/football-matches.js`: `listFootballMatches` (:57), `footballMatchDetail` (:115), `listFootballMatchDatasets` (:147), cache `footballCountCaches` (:145).
- `server/db.js`: `listHistoricalDatasets` (:188), `readHistoricalDataset` (:217), cache `historyCountCaches` (:186).
- Startup warm-up at the end of `server/index.js` calls `listHistoricalDatasets(db)` and `listFootballMatchDatasets(db)`, parsing every football blob.
- `server/refresh-flashscore-football.js:69-78` reads the existing blob and passes `existingMatches` so the provider reuses finished-match lines (`server/providers/flashscore-football.js:359`).

### Code that writes football blobs

- `server/import-flashscore-football.js`, `server/refresh-flashscore-football.js`, `server/backfill-flashscore-football.js` through `importHistoricalDataset` (`server/history.js:156`).
- `importStatsBombDataset` (`server/history.js:189`) from `server/import-statsbomb.js`; `importFbrefDataset` (`server/history.js:195`) from `server/import-fbref.js`.
- `server/import-history.js:26` (`npm run import-history`), a generic importer for any sport.

### Frontend dependencies

- History listing renders `d.matches.toLocaleString()` and `d.players.toLocaleString()` (`public/app/history.js:24`); both must be integers.
- Default History selection sorts by `b.id - a.id` (`public/app/history.js:13`).
- `/api/history?id=` is read only as `body.data.dataset` (`public/app/bootstrap.js:53`), which feeds the Players, Teams, Leaders and Player views through the dataset picker.
- Football match datasets travel in `fmd`; `public/app/bootstrap.js:79` accepts any `fmd` present in the match-dataset list. History ids travel in `dataset=history:<id>` and `hids=`; ids not in the listing are dropped safely.
- Every id validator accepts integers up to `Number.MAX_SAFE_INTEGER`.

### Existing tests that encode blob behavior

`test/api.test.js`, `test/football-matches.test.js`, `test/history-listing-cache.test.js`, `test/history-import.test.js`, `test/statsbomb-import.test.js`, `test/fbref-import.test.js`, `test/flashscore-football.test.js`, with fixtures `test/fixtures/historical-football.json`, `fbref-mini.json`, `statsbomb-mini.json`.

## Decisions

| Topic | Decision |
|---|---|
| Table layout | New football-native tables; basketball tables untouched. |
| FBref source | Re-import FBref from the local parquet (not from FBref blobs), extended to 2024/25, 2025/26, Champions League and Europa League. FBref blobs become a parity reference only. |
| Season-totals-only sources | StatsBomb is re-imported with match lines before cutover. worldfootballR is superseded by the parquet re-import. |
| Player identity | FBref players keyed by normalized name plus exact birth date. Transfermarkt bridges FBref and Flashscore. |
| New sources | Transfermarkt, football-data.co.uk, Flashscore stats backfill (only for the 2025/26 matches the parquet lacks), Flashscore lineups going forward, FPL injury snapshots. |
| football-data.co.uk access | Manual drop folder. |
| Cleanup scope | Football blobs; exported FBref CSVs (183 MB, regenerable); timestamped automatic backups. **Kept:** FBref parquet, named checkpoint backups, repair JSON files, basketball blobs. |
| History depth | 2020/21 onward for bulk sources (Transfermarkt, football-data.co.uk, FBref parquet, Flashscore backfill). StatsBomb keeps its 11 seasons. |
| Competitions from the parquet | Big 5, Champions League, Europa League. Cups and international tournaments are left out (no xG; can be added later). |
| Football ids | `football_seasons.id` starts at 1,000,001. The same id is used in `fmd`, `/api/history` and `/api/history/compare`. Old blob ids redirect through `football_blob_migrations`. |

## Architecture

New modules, each under the 650-line budget (`scripts/check-architecture.js`):

- `server/football-linking.js`: the shared resolve, link and dedupe library. Every football writer calls it; nothing else creates teams, players or matches. It is a facade over focused modules (`football-normalize.js`, `football-entities.js`, `football-match-linking.js`, `football-team-linking.js`, `football-import.js`), each well under the budget. `server/football-match-linking.js` is unrelated to the existing blob reader `server/football-matches.js`.
- `server/football-import.js`: write helpers (import runs, source matches, lines, lineups) on top of `football-linking.js`.
- `server/football-store.js`: read queries (season listing with counts, match list and detail, history dataset blocks).
- `server/football-routes.js`: the football and football-history route handlers, moved out of `server/index.js` (634 of 650 lines today). `server/index.js` keeps only a dispatch call, so its line count goes down.
- `compactHistorySnapshot` (`server/index.js:115`) moves unchanged to `server/history-compact.js` so both the basketball compare path and `server/football-routes.js` can import it. Basketball compare responses stay byte-identical (endpoint test).
- `server/migrate-football-blobs.js`: the Flashscore blob migration and the parity reports.
- `server/import-fbref-parquet.js`: FBref import from the exported CSVs, writing tables.

## Schema

Phase 1 migration (number chosen at implementation time; a new test asserts migration version prefixes are unique, because two `011-*.sql` files would silently skip one, `server/migrations.js:12,24`).

`football_competitions`: `id` TEXT PRIMARY KEY (slug), `name`, `country` NULL, `kind` CHECK IN (`league`, `cup`, `international`).

`football_seasons`: `id` INTEGER PRIMARY KEY (first row inserted with id 1000001), `competition_id`, `label` (`2023/24` or `2026`), `season_format` CHECK IN (`split`, `calendar`), `start_date`, `end_date`, UNIQUE (`competition_id`, `label`).

`football_teams`: `id` TEXT PRIMARY KEY (synthetic, `ft_` plus a random suffix), `name`, `country` NULL.

`football_players`: `id` TEXT PRIMARY KEY (synthetic, `fp_`...), `display_name`, `birth_date` NULL.

`football_source_ids`: `source`, `kind` CHECK IN (`team`, `player`) (match mapping lives in `football_source_matches.match_id`), `source_id`, `entity_id`, `confidence` CHECK IN (`exact`, `birth_date`, `anchored`, `name`, `manual`), `source_name` NULL, `linked_at`, PRIMARY KEY (`source`, `kind`, `source_id`).

`football_matches`: `id` TEXT PRIMARY KEY (synthetic, `fm_`...), `season_id`, `match_date` TEXT NOT NULL (YYYY-MM-DD, local to the venue as sources report it), `kickoff_time` NULL, `home_team_id`, `away_team_id`, `neutral_venue` INTEGER NOT NULL DEFAULT 0, `status` CHECK IN (`scheduled`, `live`, `finished`, `postponed`, `cancelled`), `home_score` NULL, `away_score` NULL, `score_source` NULL, `lines_source` NULL, `lineups_source` NULL.

`football_source_matches` (one row per source's view of a match; never deleted when matches merge): `source`, `source_match_id`, `match_id` NULL (NULL while held), `season_id`, `season_label` (as the source wrote it), `match_date`, `kickoff_time` NULL, `home_source_team_id`, `away_source_team_id`, `home_source_team_name`, `away_source_team_name` (team linking needs names of teams not yet linked), `neutral_venue`, `home_score` NULL, `away_score` NULL, `status`, `source_url` NULL, PRIMARY KEY (`source`, `source_match_id`).

`football_player_lines` (lines from every source are kept): `match_id`, `source`, `source_player_id`, `player_id`, `source_team_id`, `team_id`, `position` NULL, `minutes` REAL NOT NULL, `goals`, `own_goals`, `assists`, `shots`, `shots_on_target`, `shots_outside_box`, `key_passes`, `passes`, `passes_completed`, `tackles`, `interceptions`, `aerials_attempted`, `aerials_won`, `fouls`, `offsides`, `yellow_cards`, `red_cards` INTEGER NULL, `xg`, `xa` REAL NULL (goals, not x10), `shots_on_target_faced` INTEGER NULL, `xgot_faced` REAL NULL, `saves` INTEGER NULL, `rating` REAL NULL, `age_days` INTEGER NULL (age at the match, FBref), PRIMARY KEY (`match_id`, `source`, `source_player_id`).

`football_lineups` (every source kept): `match_id`, `source`, `source_player_id`, `player_id`, `source_team_id`, `team_id`, `role` CHECK IN (`starter`, `sub_used`, `sub_unused`), PRIMARY KEY (`match_id`, `source`, `source_player_id`).

`football_import_runs`: `id`, `source`, `competition_id` NULL, `season_label` NULL, `started_at`, `finished_at` NULL, `status` CHECK IN (`running`, `succeeded`, `failed`, `stopped`), `matches_written`, `lines_written`, `lineups_written`, `last_source_match_id` NULL (resume point), `warnings_json` DEFAULT `'[]'`.

`football_blob_migrations`: `blob_id` PRIMARY KEY, `season_id` NULL (NULL for blobs replaced by another source), `replaced_by` TEXT NOT NULL (`migration`, `fbref-parquet`, `statsbomb-reimport`), `parity_status` CHECK IN (`pending`, `passed`, `failed`), `checked_at`.

`parity_status` becomes `passed` by these checks:
- Flashscore blobs (`migration`): Phase 1 step 2 parity.
- FBref blobs (`fbref-parquet`): Phase 1 step 1 parity.
- worldfootballR blobs (`fbref-parquet`): the replacing parquet season is live and has at least as many matches with lines as the blob's `history.matches`.
- StatsBomb blobs (`statsbomb-reimport`): the re-imported season is live and its match count equals the blob's `history.matches`.

Indexes: `football_matches (season_id, match_date)`, `football_matches (home_team_id, match_date)`, `football_matches (away_team_id, match_date)`, `football_player_lines (player_id, match_id)`, `football_player_lines (team_id, match_id)`, `football_lineups (player_id)`, `football_source_ids (kind, entity_id)`.

Orphan check (run by every import and by tests): every `football_source_ids.entity_id` exists in the table its `kind` names.

### Reading one source per match

After every import touching a match, `football-linking.js` recomputes:

- `lines_source`: the first source with lines for that match, in the order FBref, Flashscore, StatsBomb, Transfermarkt.
- `lineups_source`: the first source whose lineups give 11 starters for both teams, in the order StatsBomb, Flashscore, Transfermarkt. If none does, the source with the most lineup rows, ties broken by the same order.
- `home_score`/`away_score`/`score_source`: the first source with both scores, in the order FBref metadata, Flashscore, football-data.co.uk, Transfermarkt, StatsBomb.

All reads join `football_player_lines` on `source = lines_source` (and lineups on `lineups_source`). A higher-priority source arriving later takes over automatically; nothing is overwritten or deleted.

Season aggregates sum only non-NULL values, so one Transfermarkt-only match does not null a player's season xG.

## Normalization

- **Season:** each source's own season label is mapped through a per-competition table to the canonical season (`football_seasons`). Split seasons are `YYYY/YY`, calendar seasons `YYYY`. FBref `N` maps to `(N-1)/N`. StatsBomb `YYYY/YYYY` maps to `YYYY/YY`. J1 League `"2026"` from Flashscore maps to `2026/27` (split); earlier J1 seasons are calendar. Transfermarkt start-year labels map to `N/(N+1)` for split competitions; its calendar-year convention is checked at implementation time against one known MLS match before any Transfermarkt row is written.
- **Competition names:** a fixed alias map in `server/football-linking.js`; an unknown name fails the import.
- **Season dates:** `start_date` and `end_date` are the first and last match dates seen from any source.

## Linking (`server/football-linking.js`)

### Resolve before write

Every writer calls `resolve(source, kind, sourceId)` first. A hit returns the entity id. A miss runs the linking rules below; only if they find nothing is a new entity created. Re-running any import therefore writes onto the same entities, including after merges.

### Teams (global, not per season)

1. **Seed:** an unmapped source team whose normalized name (lowercase, accents stripped, noise tokens such as `fc`, `cf`, `afc`, `ac`, `club` removed, `utd` read as `united`) equals exactly one unlinked entity team in the same competition-season links by name. `city` is kept, so "Manchester City" never matches "Manchester". Measured on a synthetic 20-team season: 4 or more exact name matches link all 20 teams through the support passes; 0 to 2 link nothing wrongly and send the rest to review. Reviewer decisions are applied as team-link overrides (`{source, sourceTeamId, sameAs: {source, sourceTeamId}}`), which also seed the support passes.
2. **Support:** for each candidate pair (source team A, entity team B), count A's source matches that have a counterpart entity match within plus or minus 1 day involving B as the same side (home or away; either side for neutral venues). Scores are not used.
3. **Assign:** one-to-one, highest support first, accepted only when support is at least 5 and at least twice the next candidate's support for either side. When no candidate reaches 5 (for example Champions League clubs from outside the Big 5, seen in only about 2 overlap matches), the name rule in step 6 applies. Remaining ties or failures go to `data/repairs/football-team-review-<date>.json`.
4. **Sparse sources** (StatsBomb single-team seasons, international tournaments): the focal team links by support; opponents link by exact normalized name or alias within that competition-season, else review. StatsBomb scores come from its `matches` file.
5. **Held matches:** a source match with either team unlinked after steps 1 to 4 is stored in `football_source_matches` with `match_id` NULL and listed in the team review file. It creates no `football_matches` row until its teams are linked, so an unlinked team can never produce a duplicate match.
6. **Teams with no shared competition-season** (for example a club FBref saw only in the Champions League while Flashscore saw it only in its domestic league) link by exact normalized name or alias, else go to review.
7. **Validation:** after linking, every source match in the run maps to at most one entity match, and every competition-season's entity match count equals the largest single-source count for it (for full-coverage sources: FBref parquet complete seasons and the Flashscore blobs). Any violation fails the run.

### Matches

Two source matches are the same entity match when they are from different sources, the same competition, the same home and away team entities (or swapped, for neutral venues), and dates within plus or minus 1 day. Two matches from the same source are never merged.

### Players

Confidence levels, strongest first:

- **`exact` (same source):** the source's own stable player id (Flashscore participant id, Transfermarkt player id, FPL element id plus season). For FBref, which has no player id, the key is normalized name plus birth date (derived from `age` and the match date); rows with no parseable age (25 of 452,168) key on normalized name, FBref team id and season and go to review.
- **`birth_date` (cross-source):** same birth date, at least one non-stop name token in common, and at least one shared entity match where both sources have the player for the same team. Used for FBref to Transfermarkt (Transfermarkt `players` carries a birth date; its column name is confirmed at implementation).
- **`anchored` (cross-source):** in a shared entity match and same team entity, minutes within 1, goals, assists, yellow and red cards equal, at least one non-stop name token in common, and the pairing is unique on both sides within that match. Requires at least 2 anchored matches and 0 contradictions. A **contradiction** is a shared match where both candidates have lines for the same team and minutes differ by more than 5 or goals differ. Used for Flashscore to Transfermarkt or FBref.
- **`name` (fallback):** used only if the Flashscore probe fails (below). Same normalized token set (at least 2 non-stop tokens), and the Transfermarkt player's last 2025/26 team is the same entity as the Flashscore player's 2026/27 team. Every `name` link is listed in the review file.
- **`manual`:** `data/football-player-links.json`.

**Stop tokens** (never count as the shared token): `de`, `da`, `do`, `dos`, `das`, `del`, `la`, `le`, `van`, `von`, `der`, `den`, `al`, `el`, `bin`, `ibn`, `junior`, `jr`, `filho`, `neto`.

**Merge rules:**
- Never auto-merge two entities that both have lines from the same source in the same match.
- An entity holds at most one source id per source, except FBref, where the name-plus-birth-date key already proves sameness.
- A merge re-points `player_id` on lines, lineups and source ids; `source_player_id` is untouched, so a merge is undone by re-pointing back.

## Unknown versus zero

- **FBref:** a line's fields from a stat table (`misc`, `passing`, `defense`, `keeper`) are NULL when the player has no row in that table for that match.
- **Flashscore:** the table writer uses `optionalValue` semantics for every count. A count field is NULL for a whole match when no line in it carries that stat type.
- **StatsBomb:** a measured-field list (goals, assists, shots, shots on target, key passes, passes, passes completed, tackles, interceptions, fouls, offsides, cards, xG, saves, minutes). Everything else is NULL. Events with `period` 5 (penalty shootout) are excluded.
- **Transfermarkt:** minutes, goals, assists, yellow and red cards; everything else NULL.
- Provider changes (`server/providers/fbref.js`, `flashscore-football.js`, `statsbomb.js`) are listed in the Phase 1 tasks; blob-format output for basketball is not affected because these providers are football-only.

## Phase 1: Consolidate what we hold

### Step 1: FBref from the parquet

1. Extend `scripts/export-pannadata-fbref.sh` to end years 2025 and 2026, to the `UCL` and `UEL` leagues, and to export `metadata`.
2. `server/import-fbref-parquet.js` reads the exported CSVs and writes source matches (official scores, FBref team ids, kickoff time), lines (with `own_goals` and `age_days`), and players keyed by name plus birth date. Playoff legs are filtered as `filterPannadataMatches` does today (`server/providers/fbref.js:199`).
3. **FBref parity** against the 20 FBref blobs (2020/21 to 2023/24): per match, line count and totals of minutes, goals, assists, shots, shots on target and xG must equal the blob's, after the allowed transformations. Written to `data/repairs/football-parity-fbref-<date>.json`.

### Step 2: Flashscore blobs

`server/migrate-football-blobs.js` migrates the 22 current blobs (lines) and 100 results-only blobs (scores) through `football-linking.js`. **Parity per source match:** each blob match maps to exactly one `football_source_matches` row; its line count and stat totals (from `source = 'flashscore'` lines only) equal the blob's. Written to `data/repairs/football-parity-flashscore-<date>.json`. A failure exits 1 and leaves `football_blob_migrations.parity_status = 'failed'`.

### Step 3: StatsBomb re-import

Fix the provider first (measured fields, period 5, no `sotf` or aerials). Re-import the 11 competition-seasons through the table writer. The plan lists the 11 `(competition_id, season_id)` pairs, read from StatsBomb's `competitions.json` when the plan is written. Requests run one at a time (concurrency 1; `server/history.js:189` currently drops the CLI concurrency and the provider defaults to 8), and the run stops on the first 403 or 429. StatsBomb lines are read only where no higher-priority source has lines; StatsBomb lineups are preferred everywhere they exist.

### Step 4: Cutover runbook

1. Stop the daily Flashscore refresh.
2. Re-run steps 1 to 3 (idempotent) so the tables include the latest blob state; all three parity reports must pass.
3. Stop the server.
4. Deploy the switched readers and writers together: `server/football-routes.js`, the table-writing Flashscore import, refresh and backfill, and `server/import-history.js` rejecting `sport: football`.
5. Start the server. The startup warm-up calls only the basketball listing and the table-backed football listing.
6. Run one Flashscore refresh; confirm the newest matches appear in Match Center.
7. Resume the daily refresh.

Migration writes run in chunks of one source season per transaction, so the basketball session's writers never wait longer than the 5000 ms `busy_timeout` (`server/db.js:61`).

Browsers may hold old listing responses for up to 15 minutes (`STABLE_READ_CACHE`, `server/index.js:37`); old ids in them still resolve through the redirect below.

### Readers after cutover

- `/api/football/match-datasets`: football seasons with at least one match; `id` is the season id; `matchCount` as today.
- `/api/football/matches?dataset=<id>` and `/api/football/matches/:id`: same response keys as today. `goalsNote` text is updated, because scores now come from official sources where available.
- `/api/history` listing: basketball rows unchanged, plus football seasons. For a football row: `players` is the number of distinct players with lines in that season, `matches` the number of matches with lines (0 and 0 for results-only seasons, as today), `source` the most common `lines_source` in that season (or `flashscore-football` when there are no lines), `importedAt` the latest `finished_at` of a succeeded import run for that season (the migration writes import runs too). Football blobs whose `football_blob_migrations.parity_status` is `passed` are excluded from the listing; all others still appear until replaced.
- `/api/history?id=`: an id at or above 1,000,000 is a football season; below is `historical_datasets`. For a football season, the store builds `teams`, `players` (with `age` from `age_days` or birth date) and opponent `splits` in the blob count format (`xgT` = xG x10, `sotf` = `shots_on_target_faced`), then passes them through the existing `toDataset`. The response omits `data.matches`, which no client reads.
- `/api/history/compare`: same routing; `compactHistorySnapshot` receives the store-built snapshot.
- **Redirects:** a request for a blob id with a `football_blob_migrations` row and a `season_id` answers with that season's data; `fmd=<old blob id>` is rewritten to the season id by the match-dataset route.

### Frontend changes

1. `historySeasonLabel` (`public/app/core.js:565`) shows labels as stored: `2023/24` becomes `23/24`, and calendar `2026` stays `2026`.
2. Default football History selection (`public/app/history.js:13`) picks the newest season of each of up to 4 competitions instead of the 4 highest ids. Basketball keeps the id sort.
3. The match-center `fmd` check (`public/app/bootstrap.js:79`) is unchanged; redirects happen server-side.

## Phase 2: Bring in new data

### Order

Transfermarkt first, then the Flashscore probe and backfill, then the identity bridge, then football-data.co.uk, then FPL. The bridge needs both Transfermarkt and the backfill.

### Transfermarkt (one-off; dataset frozen at 2026-07-06)

- **Source:** dcaribou/transfermarkt-datasets per-table files at `https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/data/{table}.csv.gz` for `games`, `appearances`, `game_lineups`, `players`, `clubs`, `competitions`. Licence CC0-1.0.
- **Download** to `data/transfermarkt/`, streamed and filtered while reading: seasons from 2020 and competitions in `football_competitions`. The importer checks free disk before downloading and stops below 2 GB free.
- **Writes:** source matches, lines (minutes, goals, assists, cards), lineups (`starting_lineup` to `starter`; `substitutes` to `sub_used` with minutes, else `sub_unused`), players with birth date, all through `football-linking.js`.

### Flashscore probe and backfill

1. **Probe** one finished match per competition-season in scope (Big 5 and Champions League, 2025/26): fetch the `epmsse` and `epmsd` payloads (`server/providers/flashscore-football.js:363-364`), record whether player stats are present and whether the settings payload has a starter field. Results go into this spec's "Probe results" section.
2. **Scope if stats are present:** 2025/26 Big 5 matches after the parquet cutoff (about 872), the 2 matchdays before each league's cutoff as an identity and team-linking overlap (about 100), Champions League 2025/26 after 10 December 2025 (about 86), and the 2 Champions League league-phase matchdays before that date (36). About 1,100 matches, or 2,200 requests: about 75 minutes at one request every 2 seconds.
3. **Command:** `npm run backfill-flashscore-football -- --player-stats --competition <list> --seasons 2025/26`. The Champions League is added to the backfill's competition list (today it covers only `TOP_DOMESTIC_COMPETITIONS`, `server/backfill-flashscore-football.js:15`).
4. **Provider changes:** match concurrency 1 for backfill (today `matchConcurrency` 4 with two parallel requests each, `server/providers/flashscore-football.js:300,355`); HTTP 403 and 429 propagate instead of being swallowed by the catch at `:368-372`; the run records `last_source_match_id` and resumes per match; a stopped run is `stopped`, not `succeeded`.
5. **If stats are absent:** no backfill. 2025/26 after the parquet cutoff keeps Transfermarkt lines only, and Flashscore 2026/27 Big 5 players link through the `name` fallback.

### Identity bridge

Run after Transfermarkt and the backfill: FBref to Transfermarkt by `birth_date`, then Flashscore to Transfermarkt or FBref by `anchored` over the backfill overlap and the January to June 2026 matches of calendar-year competitions Transfermarkt covers (J1 League has no matches in that window). Unlinked and conflicting players go to `data/repairs/football-identity-review-<date>.json`.

### Flashscore lineups going forward

The parser keeps every player in the settings payload, including those with no stat entries (`:209`) or zero minutes (`:213`), as lineup rows. With a starter field: `starter`, `sub_used`, `sub_unused`. Without: `sub_used` for players with minutes, `sub_unused` otherwise, and lineups from Flashscore never win `lineups_source` over a source with starters.

### football-data.co.uk (manual drop folder)

- **Input:** user-downloaded files in `data/football-data/`: `mmz4281/{YYZZ}/*.csv` (or the season `data.zip`) and `new/{CODE}.csv`. CSVs carry a UTF-8 BOM and dd/mm/yyyy dates; column key in the site's `notes.txt`.
- **Importer:** `server/import-football-data.js`, no network requests. Seasons 2020/21 onward.
- **Writes:** source matches (results), `football_match_team_stats` (`match_id`, `team_id`, `source`, `shots`, `shots_on_target`, `corners`, `fouls`, `yellow_cards`, `red_cards`, `xg` from 2026/27 `HxG`/`AxG`; PRIMARY KEY (`match_id`, `team_id`, `source`)), and `football_match_odds` (`match_id`, `source`, `bookmaker`, `market` CHECK IN (`1x2`, `ou25`, `ah`), `snapshot` CHECK IN (`pre_close`, `close`), `line` NULL, `price_home`, `price_draw`, `price_away`, `price_over`, `price_under` NULL; PRIMARY KEY (`match_id`, `source`, `bookmaker`, `market`, `snapshot`)). Bookmaker codes come from each file's header.
- **Known limits:** Pinnacle closing odds are complete through 2024/25, partial in 2025/26, absent in 2026/27; Betfair Exchange and market-average closing odds cover the later seasons. The source of the 2026/27 xG columns is undocumented.

### FPL injury snapshots (Premier League only)

- **Source:** `https://fantasy.premierleague.com/api/bootstrap-static/`, one request per run. `server/snapshot-fpl-status.js`, scheduled by the user.
- **Table:** `football_player_status_snapshots`: `captured_at`, `source` (`fpl`), `season_label`, `source_player_id` (FPL element id; ids reset each season), `player_id` NULL, `team_source_id`, `status`, `news`, `chance_of_playing_next_round` NULL, `chance_of_playing_this_round` NULL, PRIMARY KEY (`captured_at`, `source`, `season_label`, `source_player_id`).
- **Linking:** `anchored` is impossible (no match data), so FPL links by `name` rules plus same team entity; unlinked rows are stored and listed in the review file.

Phase 2 tables arrive in their own migration.

## Phase 3: Cleanup (irreversible)

Each step is confirmed with the user when it is reached.

### Gates (all must hold)

1. **Fresh parity:** steps 1 and 2 parity re-run immediately before deletion, over blob-era source matches only (current-season matches newer than the blobs are excluded), and pass.
2. Every football endpoint has served from tables through at least one refresh, and endpoint tests pass.
3. StatsBomb re-import finished and its seasons are visible.
4. Team and identity review files are resolved: no unresolved conflicts; leftover unlinked players are accepted in writing in the review file.
5. For worldfootballR blobs: FBref parquet lines for Big 5 2024/25 and 2025/26 are live (they hold xG, shots and passing; Transfermarkt lines do not count).
6. **Disk:** free space at least 3 times the database size before step 2 of the order below (one copy for the checkpoint, up to two for `VACUUM`).

### Order

1. Stop the server and the refresh.
2. Checkpoint backup to `data/backups/checkpoints/app.db-before-football-blob-delete-<date>.db`. `scripts/storage-retention.js` scans only the top level of `data/backups/` (`:9-10`), so the checkpoint is never rotated out.
3. Delete football rows from `historical_datasets` whose `football_blob_migrations.parity_status` is `passed` (worldfootballR rows only when gate 5 also holds).
4. Prune automatic backups with `scripts/storage-retention.js` (keep 3), targeting only timestamped `app.db-YYYY-MM-DDTHH-MM-SS-mmmZ.db` files. Named checkpoints (`app.db-before-*.db`) and JSON repair files stay. Agree the prune with the basketball session first.
5. `VACUUM` (WAL mode may need up to twice the database size in free space).
6. Delete `data/fbref-pannadata/exported/` (183 MB; regenerable with `scripts/export-pannadata-fbref.sh`). The parquet stays.
7. Start the server and the refresh.
8. **Optional, separate confirmation:** retire the legacy API-Football rows in `players`, `teams` and `player_splits` (sport `football`). This requires changing `ensureSeeded` (`server/index.js:605-607`), which reloads the sample football league whenever the football player count is 0, and pointing `/api/dataset?sport=football` at the latest table-backed season.

## Disk budget

Free space was 5.5 GB on 2026-11-28.

| Event | Approximate cost |
|---|---|
| Automatic `VACUUM INTO` backup per pending migration (`server/db.js:73`, `server/migrations.js:41`) | about 400 MB each; Phase 1, Phase 2, and any basketball migration |
| FBref re-export for 2025, 2026, UCL, UEL | about 120 MB of CSVs (deleted in Phase 3) |
| Phase 1 tables (FBref and Flashscore lines, about 450k rows) | about 150 MB |
| Transfermarkt filtered download plus tables | about 300 MB |
| Phase 3 checkpoint backup | about the database size |
| Phase 3 `VACUUM` | up to twice the database size, temporarily |

Every importer that downloads or exports checks free space first and stops below 2 GB.

## Testing

- **Fixtures** per source in `test/fixtures/`: a parquet-export CSV set (one match per table, plus metadata), a small Flashscore blob with lines, a results-only Flashscore blob, a StatsBomb match with a shootout, Transfermarkt CSV excerpts, a football-data.co.uk CSV with BOM and dd/mm/yyyy dates, an FPL `bootstrap-static` excerpt.
- **Normalization:** every season convention including J1 2026; alias map rejects unknown names; birth date from `years-days` age.
- **Unknown versus zero:** FBref missing table row gives NULL; Flashscore missing stat type gives NULL for the match; StatsBomb unmeasured fields NULL; shootout events excluded.
- **Team linking:** a full season links 20 of 20 teams with no score input; same-day same-score fixtures do not cause false pairs; a single-team StatsBomb season links its focal team and name-matched opponents and creates no duplicate matches.
- **Player linking:** two FBref ids for one person (same name and birth date) merge; two people with one FBref name (different birth dates) stay apart; anchored pairs need 2 matches and no contradiction; stop tokens never count; an entity never gets two lines from one source in one match; a merge can be undone by re-pointing.
- **Resolve before write:** after a merge, a re-run of the Flashscore import writes onto the merged entity and creates no player.
- **Selection:** a higher-priority source arriving later becomes `lines_source` without deleting the other lines; season aggregates skip NULLs.
- **Parity:** a fixture blob passes; a doctored blob fails with exit code 1; parity ignores current-season matches newer than the blob.
- **Endpoints:** football responses match captured blob responses after the allowed transformations; basketball `/api/history` rows (filtered by sport) are byte-identical; ids at or above 1,000,000 route to football; old blob ids redirect.
- **Backfill:** a stubbed 429 stops the run with status `stopped`; resume starts after `last_source_match_id`.
- **Migrations:** version prefixes are unique.
- **Existing tests** listed under Current state are updated to the table-backed paths in the same tasks that switch each path.
- `npm test` and `npm run architecture:check` pass before each phase is reported done.

## Coordination

- Another session is changing the basketball prediction pipeline in this folder. Football work adds new modules and reduces `server/index.js` to a dispatch call for football routes; basketball branches are untouched.
- Line numbers in `server/index.js` drift while that session works; plans cite function and route names there, not line numbers.
- The backup prune in Phase 3 is agreed with that session before it runs.
- This folder is not a git repository, so this spec is not committed.

## Probe results

Filled in by Phase 2's Flashscore probe before the backfill runs:

- Player stats present for archived 2025/26 matches, per competition: not yet probed.
- Starter field in the settings payload: not yet probed.

## Unverified, carried as risks

- Transfermarkt's calendar-year label convention and its birth-date column name (checked at implementation before any write).
- Transfermarkt coverage of K League 1, Chinese Super League and Saudi Pro League.
- Transfermarkt's own terms (the dataset is CC0; the upstream pages are scraped).
- Flashscore's terms for its internal feed hosts (`server/providers/flashscore-football.js:10-11`). Mitigated by concurrency 1, throttling and stop-on-error.
- FPL terms.
- The source of football-data.co.uk's 2026/27 xG.
- Disk estimates in the budget table are approximate; the 2 GB stop rule is the control.
