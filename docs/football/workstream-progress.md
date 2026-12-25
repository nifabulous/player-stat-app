# Football workstream progress

Branch `feature/football-expansion`, worktree `player-stat-football`. Owner: Claude (football engine and intelligence).
Platform contracts, migration numbering and shared entry points belong to the platform workstream.

## Status

| PR | Deliverable | State |
|---|---|---|
| F01 | Football data integrity | Audit complete and code fixes merged. The repairs for findings 10 and 11 and the finding 15 club merge are applied to the live database. Findings 6 and 7 are open. |
| F02 | Top 30 leagues and priority cups | All 49 targets are registered and named by a provider config. Ten opt-in leagues are imported live and scheduled (`SCHEDULED_OPT_IN_KEYS`); the other 15 opt-in competitions each need a reviewed first import. |
| F05 | Goal kick markets | Capture, quotes, forecast and settlement built, and the migration is applied on live. No forward evaluation is recorded here. Throw-in counts are captured; throw-in markets are left for F07. |
| F03, F04, F06 to F13 | Everything else | Not started. |

## F01 audit findings

Storage is already null-safe: `football-import.js` writes missing stats as NULL and its comment says so.
The defects are on the read side and in a few provider assumptions.

| # | Finding | Where | State |
|---|---|---|---|
| 1 | A stat the provider never reported was read as 0 but its minutes still counted as exposure, deflating per-90 rates. Measured: 1.359 shots per 90 against 2.304 for the same player once unreported rows are ignored. | `server/football-player-props.js` `projectPropStats` and the `PROP_MARKET_SPECS` rate functions | Fixed |
| 2 | Player history joined `football_player_lines` without matching `lines_source`, so a match with lines from two sources counted twice. | `batchPlayerHistoryBefore` | Fixed |
| 3 | Player history had no `result_observed_at` cutoff, so a result first observed after the prediction cutoff could feed that prediction. `indexSquadPlayers` already applied the cutoff, so the two paths disagreed. | `batchPlayerHistoryBefore` | Fixed |
| 4 | Legacy API-Football adapter writes `sotf` and `sv` as 0 for outfield players. Retracted: an outfield player cannot make saves or face shots on target, so these are structural zeros, and `test/providers.test.js` asserts them. No API-Football rows exist in the canonical football tables. | `server/providers/api-football.js` | Not a defect. |
| 5 | Flashscore parser reads a stat that appears in the match feed but not for a given player as 0 (`countValue`). Checked against one recorded payload (Hull v Tottenham, 2026-12-14): every stat type listed an entry for all 40 players, including the 8 with 0 minutes, so no player-level gap occurred. One top-flight match only. | `server/providers/flashscore-football.js` | Low risk on this evidence. Re-check on a lower-tier or older match. |
| 6 | A line with no minutes is stored as 0 minutes (`Number(line.counts?.min ?? 0)`), which reads as "did not play" rather than "unknown". Schema has `minutes NOT NULL`. | `server/football-source-adapters.js` | Open. Fix needs a decision: skip the line or add a nullable minutes marker. |
| 7 | Team red cards default to 0 when yellow cards are reported and red is not (`football-team-stats.js`). Player feed evidence says card types come with explicit zeros, but the team stats parser reads a different payload. | `server/football-team-stats.js` | Open. Needs its own recorded payload. |
| 8 | `player_carded` read a missing card column as 0. It now requires both card columns and skips incomplete appearances, like the other markets. Loopkeeper objected to every variant tried over 7 rounds, including contradictory advice on StatsBomb rows; its residual objection is that dropping incomplete rows is a complete-case sample. Evidence gathered 2026-12-18 for the follow-up: (a) the recorded Flashscore player payload lists `CARDS_RED` and `CARDS_YELLOW` for every player with an explicit `"0"`; (b) Flashscore player-line card sums equal Flashscore's own team-stats feed for 9,022 of 9,086 team-matches on yellows and 9,083 of 9,086 on reds; (c) 10 of 10 sampled Premier League matches matched ESPN exactly on yellow and red totals, including 6 with a red card (team totals only, one league); (d) live DB: 420 of 658,136 appearances lack a card column, all from statsbomb (420 of 10,518). fbref and transfermarkt disagree on red cards (47 percent agreement where either shows a red, 11,375 shared matches). The residual complete-case concern is bounded by (d): about 0.06 percent of rows. | `server/football-player-props.js` `player_carded` | Fixed. Residual review concern tracked as a GitHub issue. |

### Second pass (live database, read-only, 2026-12-18)

| # | Finding | Evidence | State |
|---|---|---|---|
| 9 | `result_observed_at` is only recorded for live-captured Flashscore results. fbref, transfermarkt and statsbomb matches (17,068 finished matches with lines) all have it NULL, meaning a historical import. PR #74 required it to be non-NULL in player history, which would have dropped all of them once identities were merged. Treating NULL as available would leak data into forecasts with an earlier cutoff, so history now treats a selected line as available only when both conditions hold, for every source: the latest successful import of its source, competition and season (`football_import_runs.finished_at`) is at or before the cutoff, and any recorded result observation is too. The squad index (which players can be matched to a quote) uses the same rule. It used to require a non-NULL `result_observed_at`, which excluded every fbref, transfermarkt and statsbomb match from squad candidates; those matches are now eligible once imported, so more quoted players can be matched. A match with no establishable availability is excluded. Known limitation, chosen deliberately: availability uses the latest successful import, not the latest one at or before the cutoff, because a re-import rewrites a source's lines and may have added matches the earlier import lacked. A backtest with a cutoff between two imports therefore sees less history than existed, never more. Exact reconstruction needs a per-record import timestamp, which is a schema change for the platform workstream. Every NULL match has such an import run (all imported 2026-11-28), so live forecasts are unaffected. A forecast with a cutoff before 2026-11-28 sees no fbref, transfermarkt or statsbomb history, which is intended: this system did not have it. | 12,547 fbref, 4,174 transfermarkt, 347 statsbomb NULL; 4,556 flashscore set; 17,068 of 17,068 have an import run | Fixed |
| 10 | FBref `kickoff_time` is a bare local time such as `20:00` with no date or zone. `recomputeMatch` copied it into 12,469 canonical matches. Compared as text with ISO cutoffs it sorted wrongly and silently dropped evening matches from history. Canonical kickoff is now a UTC ISO instant or NULL (an offset is converted to UTC, a value with no zone is rejected); the raw value stays on the source row. | 12,469 bare, 7,347 ISO, none of the bare ones had an ISO alternative | Fixed. Repair clears existing rows. |
| 11 | Legacy Flashscore `source_match_id` values carry the `flashscore-football-match-` prefix (38,832 of 46,179). Current code writes the bare id, so a re-import staged a second source match, which attached to a second canonical match because a match accepts one Flashscore source. Result: 105 duplicate scheduled fixtures (Eredivisie 99, La Liga 5, Scottish Premiership 1), and any re-import of a historical season would have duplicated finished matches. Staging now renames a legacy row to the bare id first. | 6,582 prefixed rows have a bare twin; 105 of those sit on two canonical matches | Fixed. Repair merges existing rows. |
| 12 | The same person exists once per provider and the importers never merge them: 6,439 players have a twin with the same name and birth date (fbref and transfermarkt). Player history keyed by one id missed the other provider's matches. History now merges ids that share a name and birth date, using an alias only once its identity was linked (`football_source_ids.linked_at`) at or before the cutoff. Every line must also have its own source-player link at or before the cutoff. Each match is still read from its one selected lines source, so nothing is double counted. | 6,439 pairs, 5,702 share at least one match across sources, 0 share a match within one source | Fixed at read time. The stored identities are not merged; that needs a reviewed identity migration. |
| 13 | 25,643 finished matches have no player lines (7,867 in the last two years). A coverage gap, not a defect. Prop projections for those matches have no history. | | Reported. Belongs in F03 coverage assessment. |
| 14 | 1 of 58 Flashscore lineups was observed after kickoff. | | Reported. Negligible. |
| 15 | 30 clubs are stored twice (one entity per source naming), with about 3,500 matches duplicated across the top European leagues and UEFA competitions, seasons 2020/21 to 2025/26. See Finding 15. | `football_teams`, `football_matches` | Merge of 29 applied to live 2026-12-19; Feyenoord merged after a reviewed score correction the same day. |

Checked and clean: duplicate canonical matches on the same date, a player on both teams in one match, lines for a team that did not play, lines on unfinished matches, stat-less lines, match dates outside their season window, and market quotes captured after kickoff (none of 329,812).

Not covered by an automated check: transfers. A player on two teams in one match or on one day does not occur, so transfers do not currently corrupt history. Date-effective squad membership is part of the basketball identity work and the football equivalent is future work.

### Data repair runbook

`scripts/repair-football-integrity.js` fixes findings 10 and 11 in existing data. It is idempotent and the default is a dry run that opens the database read-only.

```sh
node scripts/repair-football-integrity.js
node scripts/repair-football-integrity.js --apply
```

`--apply` takes a full backup first and refuses to run during the 07:30 to 08:30 WAT import window. Tested on a copy of the live database (taken read-only, not the live file):

| Measure | Before | After |
|---|---:|---:|
| Canonical matches | 49,881 | 49,776 |
| Near-duplicate match pairs | 105 | 0 |
| Prefixed Flashscore ids | 38,832 | 0 |
| Bare FBref kickoffs | 12,469 | 0 |
| Player lines, lineups, predictions, quotes | unchanged | unchanged |
| Matches left without a source, orphaned lines | 0 | 0 |

The repair ran with nothing skipped. It was applied to the live database on 2026-12-18 at 21:39 WAT after a full backup (`data/backups/app.db-2026-12-18T20-39-26-090Z.db`) and the dry run now reports zero work. Live result: matches 49,881 to 49,776, near-duplicate pairs 105 to 0, prefixed ids 38,832 to 0, bare kickoffs 12,469 to 0, with lines, lineups and predictions unchanged and no orphans. Market quotes rose by 1,504 because the running server kept capturing them.

## F02 coverage assessment

`server/football/competition-targets.js` lists the 49 P1 targets and `server/football/coverage-audit.js` compares them
with the registry, the Flashscore config and the football-data.co.uk code map. "Wired" means a provider config names
the competition. It does not mean data was imported or verified.

| Group | Targets | Registered | Named by a provider config |
|---|---:|---:|---:|
| Domestic leagues | 30 | 30 | 30 |
| Continental and international | 13 | 13 | 13 |
| Domestic cups | 6 | 6 | 6 |
| Total | 49 | 49 | 49 |

The football registry (`football-normalize.js`) now registers every target, and the 25 Flashscore configs that were
missing are in `OPT_IN_COMPETITIONS` in `server/providers/flashscore-football.js`. They are selectable by name
(`--competition efl-championship`). The scheduled refresh and import cover the 24 competitions they covered before, plus
the opt-in competitions listed in `SCHEDULED_OPT_IN_KEYS`: EFL Championship, 2. Bundesliga, Serie B, La Liga 2, Ligue 2,
Danish Superliga, Greek Super League, Eliteserien, Allsvenskan and Ekstraklasa. Give each remaining opt-in competition a
reviewed first import, with team linking checked, before you add it to that list. `server/import-transfermarkt.js` also
keeps its previous scope.

**What the probe checked (2026-12-18, public Flashscore pages, about 100 requests).** For each competition: the results
page title, the tournament and country ids and season the page exposes, one finished match's player statistics
(GraphQL) and its team statistics feed. Nothing was imported.

| Competition | Season | Finished matches on first results page | Span of that page | Player statistics (one match) | Team stats | Goal kicks |
|---|---|---:|---|---|---|---|
| EFL Championship | 2026/2027 | 120 | 2026-10-24 to 2026-12-18 | 29 lines, 22 stat fields | yes | yes |
| 2. Bundesliga | 2026/2027 | 104 | 2026-09-06 to 2026-12-18 | 32 lines, 22 stat fields | yes | yes |
| La Liga 2 | 2026/2027 | 107 | 2026-10-11 to 2026-12-14 | 32 lines, 22 stat fields | yes | yes |
| Serie B | 2026/2027 | 104 | 2026-10-18 to 2026-12-18 | 31 lines, 22 stat fields | yes | yes |
| Ligue 2 | 2026/2027 | 108 | 2026-08-28 to 2026-12-14 | 29 lines, 22 stat fields | yes | yes |
| Danish Superliga | 2026/2027 | 102 | 2026-07-24 to 2026-12-07 | 32 lines, 22 stat fields | yes | yes |
| Greek Super League | 2026/2027 | 97 | 2026-08-22 to 2026-12-16 | 32 lines, 22 stat fields | yes | yes |
| Norwegian Eliteserien | 2026 | 110 | 2026-08-16 to 2026-12-17 | 30 lines, 22 stat fields | yes | yes |
| Allsvenskan | 2026 | 107 | 2026-08-23 to 2026-12-06 | 32 lines, 22 stat fields | yes | yes |
| Polish Ekstraklasa | 2026/2027 | 104 | 2026-09-11 to 2026-12-17 | 31 lines, 22 stat fields | yes | yes |
| Copa Libertadores | 2027 | 0 | none yet | no finished match to sample | no finished match to sample | n/a |
| Copa Sudamericana | 2027 | 0 | none yet | no finished match to sample | no finished match to sample | n/a |
| AFC Champions League Elite | 2026/2027 | 99 | 2026-08-11 to 2026-12-08 | 32 lines, 22 stat fields | yes | yes |
| CAF Champions League | 2026/2027 | 108 | 2026-09-04 to 2026-12-18 | 31 lines, 22 stat fields | yes | yes |
| FIFA Club World Cup | 2025 | 64 | 2025-06-01 to 2025-07-13 | 30 lines, 22 stat fields | yes | no |
| FA Cup | 2026/2027 | 108 | 2026-10-06 to 2026-12-07 | 32 lines, 22 stat fields | yes | yes |
| EFL Cup | 2026/2027 | 88 | 2026-08-01 to 2026-12-17 | 32 lines, 22 stat fields | yes | yes |
| Copa del Rey | 2026/2027 | 107 | 2026-10-04 to 2026-12-17 | 32 lines, 22 stat fields | yes | yes |
| Coppa Italia | 2026/2027 | 33 | 2026-08-08 to 2026-12-16 | 32 lines, 22 stat fields | yes | yes |
| DFB-Pokal | 2026/2027 | 56 | 2026-08-21 to 2026-12-02 | 32 lines, 22 stat fields | yes | yes |
| Coupe de France | 2026/2027 | 143 | 2026-11-13 to 2026-12-18 | 29 lines, 22 stat fields | yes | yes |
| UEFA Euro | 2028 | 0 | none yet | no finished match to sample | no finished match to sample | n/a |
| FIFA World Cup | 2026 | 103 | 2026-06-12 to 2026-07-19 | 34 lines, 22 stat fields | yes | yes |
| African Cup of Nations | 2027 | 105 | 2026-03-27 to 2026-11-17 | 31 lines, 22 stat fields | yes | yes |
| Copa America | 2024 | 32 | 2024-06-21 to 2024-07-15 | not available on the sampled match (HTTP 404) | yes | no |

What this supports and what it does not:
- Every page is the intended competition by title, and every one with a finished match has full player lines (22 stat
  fields populated) and team statistics. Coverage was sampled on one match each, not across a season.
- Copa Libertadores, Copa Sudamericana and Euro have no results on the page Flashscore shows as current (editions 2027
  and 2028); import an earlier edition with `--season`. Copa America's current page is the 2024 edition, and the one
  sampled match had no player statistics (HTTP 404), so its player coverage is unverified. Goal kicks exist from the
  2026/27 season only (see F05), so older editions have none.
- Flashscore titles the top-tier AFC competition "AFC Champions League"; it is mapped to AFC Champions League Elite on
  that basis. The Greek page shows no season text; its feed carries the same season id as the other 2026/27 leagues.
- Domestic cups include lower-division clubs the database does not know, so a first import will hold matches until
  those teams are linked. That is the expected review step, not a defect.
- football-data.co.uk codes for the new leagues have not been looked up. They must come from the provider.

### EFL Championship first import review (2026-12-18)

First reviewed import of a competition from `OPT_IN_COMPETITIONS`, run against a copy of the live database
(`node server/import-flashscore-football.js --competition efl-championship`). Imported into the live database on
2026-12-19 (below).

| Check | Result |
|---|---|
| Matches | 552 written (253 finished, 299 scheduled) = 24 teams x 23 home games, the whole 2026/27 season. 0 held, 0 team links needing review |
| Teams | 24. 7 matched existing teams (Burnley, Norwich, Sheffield Utd, Southampton, Watford, West Ham, Wolves, all with Premier League history). 16 are new clubs. 1 would have been a duplicate (below) |
| Player lines | 7,846 over 253 finished matches (about 31 per match, at least 12 per side, none under 11). Shots, passes, tackles, xG and cards populated for 100 percent of lines, ratings 92.5 percent, the same as the Premier League import from the same source. Maximum minutes 90 |
| Team statistics | All 253 finished matches have shots, corners and xG for both teams |
| Results against ESPN | League table rebuilt from the imported matches and compared with ESPN's Championship standings: 23 of 24 teams match on played, points, goals for and against. Southampton matches on played and goals but is 4 points higher in ours; ESPN records a 4 point deduction for them, which a table built from results cannot show. An aggregate check, not match by match |
| Nothing else changed | Matches outside the Championship are unchanged (49,776 before, 50,328 after, +552) |

**Finding: West Brom was created as a second club.** The Flashscore team "West Brom" did not link to the existing
"West Bromwich Albion" (FBref and Transfermarkt ids, 38 Premier League 2020/21 matches), because team linking works within
one competition and season and the names differ. A heuristic search of the 17 teams the import created for near
duplicates found only this one real case; the other hits were shared words ("West", "Utd", "City").

**Fix.** `data/football-team-link-overrides.json` holds reviewed link decisions and `server/football-import.js` applies
them on every import (`server/football-team-overrides.js` validates the file). An override applies only to teams in the
import, is skipped and reported (`skippedTeamOverrides`) when its target club is not in that database or the source team
is already linked to a different club, and never remaps a team that already has matches. With it, a second import on a
fresh copy gives one West Bromwich Albion with 84 matches (38 Premier League plus 46 Championship) and 16 new teams.

**For the live import.** `import-flashscore-football.js` opens the database with the migrating `openDb`, which applies any
pending migrations to the live file. Migrations 030 and 031 were pending when this import ran, so it used `--no-migrate`:

```sh
PSL_DB=data/app.db node server/import-flashscore-football.js --competition efl-championship --no-migrate
```

Take a backup first and run outside the 07:30 to 08:30 WAT import window. It makes about 800 requests (three per
finished match, 253 today, plus the results pages) at the provider's default concurrency of 4. 

**Live import (2026-12-19, 00:18 WAT).** Backed up first (3.3 GB, verified), then run with `--no-migrate`. Result matches
the review exactly: matches 49,776 to 50,328 (+552), teams 954 to 970 (+16), players +529, lines +7,846; all 552 source
matches attached, none held; one West Bromwich Albion with 84 matches linked through the reviewed override; matches
per competition unchanged except the added `efl-championship`; schema version unchanged (31); `quick_check` and
`foreign_key_check` clean. `efl-championship` is now in `SCHEDULED_OPT_IN_KEYS`, so the scheduled refresh keeps it
current.

### 2. Bundesliga first import review (2026-12-19)

Run against a fresh copy of the live database (`--competition 2-bundesliga --no-migrate`), then imported live (below).

| Check | Result |
|---|---|
| Matches | 306 written (137 finished, 169 scheduled) = 18 teams x 17 home games, the whole 2026/27 season. 0 held, 0 team links needing review |
| Teams | 18. Nine linked to existing teams through their Flashscore ids (Bochum, Hertha Berlin, Heidenheim, Wolfsburg, Holstein Kiel, Darmstadt, Arminia Bielefeld, Greuther Furth, St. Pauli). Nine are new clubs (VfL Osnabruck, Kaiserslautern, Karlsruher SC, Magdeburg, Braunschweig, SG Dynamo Dresden, Nurnberg, Cottbus, Hannover). No duplicates of the nine: a name-token search and a direct search for each German spelling found no look-alike. The only hits were "SG" matching "Royale Union SG" |
| Player lines | 4,262 over 137 finished matches (about 31 per match, none under 11 per side). Shots, passes, xG and cards populated for 100 percent of lines, ratings 90.8 percent. Maximum minutes 90 |
| Team statistics | All 137 finished matches have corners and xG for both teams |
| Results against ESPN | League table rebuilt from the imported matches matches ESPN's 2. Bundesliga standings for 18 of 18 teams on played, goals for, goals against and points. An aggregate check, not match by match |
| Overrides needed | None |

**Live import (2026-12-19, 00:56 WAT).** Backed up first (3.4 GB, verified), then run with `--no-migrate`. Result matches
the review exactly: matches 50,328 to 50,634 (+306), teams 970 to 979 (+9), players +394, lines +4,262; all 306 source
matches attached, none held; matches per competition unchanged except the added `2-bundesliga`; schema version
unchanged (31); `quick_check` and `foreign_key_check` clean. `2-bundesliga` is now in `SCHEDULED_OPT_IN_KEYS`.

### Serie B first import review (2026-12-19)

Run against a fresh copy of the live database taken after the club merge (`--competition serie-b --no-migrate`), then imported live (below).

| Check | Result |
|---|---|
| Matches | 380 written (171 finished, 209 scheduled) = 20 teams x 19 home games, the whole 2026/27 season. 0 held, 0 team links needing review |
| Teams | 20. Six linked to existing teams through their Flashscore ids (Empoli, Cremonese, Benevento, Hellas Verona, Sampdoria, Pisa). Fourteen are new clubs (Vicenza, Catanzaro, Modena, Mantova, Carrarese, Entella, Sudtirol, Avellino, Arezzo, Ascoli, Cesena, Palermo, Juve Stabia, Padova). A name-token search found no look-alike of the new clubs |
| Player lines | 5,390 over 171 finished matches (about 31 per match, none under 11 per side). Shots, passes, xG and cards populated for 100 percent of lines, ratings 93.3 percent. Maximum minutes 90 |
| Team statistics | All 171 finished matches have corners and xG for both teams |
| Results against ESPN | League table rebuilt from the imported matches matches ESPN's Italian Serie B standings (`ita.2`) for 20 of 20 teams on played, goals for, goals against and points. An aggregate check, not match by match |
| Overrides needed | None |

**Live import (2026-12-19, 11:12 WAT).** Backed up first (3.5 GB, `quick_check` ok), then run with `--no-migrate`. Result
matches the review exactly: matches 47,153 to 47,533 (+380), teams 950 to 964 (+14), players +484, lines +5,390; all 380
source matches attached, none held; matches per competition unchanged except the added `serie-b`; schema version
unchanged (31); `quick_check` and `foreign_key_check` clean; no duplicate matches. 172 unattached Transfermarkt source
matches existed before and are unchanged. `serie-b` is now in `SCHEDULED_OPT_IN_KEYS`.

### La Liga 2 first import review (2026-12-19)

Run against a fresh copy of the live database (`--competition la-liga-2 --no-migrate`), then imported live (below).

| Check | Result |
|---|---|
| Matches | 462 written (198 finished, 264 scheduled) = 22 teams x 21 home games, the whole 2026/27 season. 0 held, 0 team links needing review |
| Teams | 22. Eleven linked to existing teams through their Flashscore ids (Andorra, Cadiz, Oviedo, Granada, Valladolid, Mallorca, Eibar, Las Palmas, Girona, Leganes, Almeria). Eleven are new clubs. The near-duplicate search flagged Real Sociedad B and Celta Vigo B against their first teams; these are reserve sides, distinct clubs, and were kept separate |
| Player lines | 6,262 over 198 finished matches (about 32 per match). Shots, passes, xG and cards populated for 100 percent of lines, ratings 93.0 percent. Maximum minutes 90. One finished match (Tenerife 2-2 Andorra, 2026-11-02) has no player lines in the Flashscore feed; its score is stored and the lines stay missing, not zero |
| Team statistics | All 198 finished matches have corners and xG for both teams |
| Results against ESPN | League table rebuilt from the imported matches matches ESPN's Spanish LALIGA 2 standings (`esp.2`) for 22 of 22 teams on played, goals for, goals against and points. An aggregate check, not match by match |
| Overrides needed | None |

**Live import (2026-12-19, 11:22 WAT).** Backed up first (3.5 GB, `quick_check` ok), then run with `--no-migrate`. Result
matches the review exactly: matches 47,533 to 47,995 (+462), teams 964 to 975 (+11), players +567, lines +6,262; all 462
source matches attached, none held; matches per competition unchanged except the added `la-liga-2`; schema version
unchanged (31); `quick_check` and `foreign_key_check` clean; no duplicate matches. `la-liga-2` is now in `SCHEDULED_OPT_IN_KEYS`.

### Ligue 2 first import review (2026-12-19)

Run against a fresh copy of the live database (`--competition ligue-2 --no-migrate`), then imported live (below).

| Check | Result |
|---|---|
| Matches | 306 written (135 finished, 171 scheduled) = 18 teams x 17 home games, the whole 2026/27 season. 0 held, 0 team links needing review |
| Teams | 18. Twelve linked to existing teams through their Flashscore ids (Sochaux, Saint-Etienne, Dunkerque, Montpellier, Dijon, Metz, Guingamp, Nantes, Red Star, Reims, Clermont, Rodez). Six are new clubs (Grenoble, Nancy, Boulogne, Pau FC, Annecy, Laval). The near-duplicate search flagged only Pau FC against unrelated clubs sharing the word "FC"; none is a duplicate |
| Player lines | 4,221 over 135 finished matches (about 31 per match, none under 11 per side). Shots, passes, xG and cards populated for 100 percent of lines, ratings 92.1 percent. Maximum minutes 90 |
| Team statistics | All 135 finished matches have corners and xG for both teams |
| Results against ESPN | League table rebuilt from the imported matches matches ESPN's French Ligue 2 standings (`fra.2`) for 18 of 18 teams on played, goals for, goals against and points. An aggregate check, not match by match |
| Overrides needed | None |

**Live import (2026-12-19, 11:31 WAT).** Backed up first (3.5 GB, `quick_check` ok), then run with `--no-migrate`. Result
matches the review exactly: matches 47,995 to 48,301 (+306), teams 975 to 981 (+6), players +430, lines +4,221; all 306
source matches attached, none held; matches per competition unchanged except the added `ligue-2`; schema version
unchanged (31); `quick_check` and `foreign_key_check` clean; no duplicate matches. The name-free split-club scan after
the import finds only the held Feyenoord pair. `ligue-2` is now in `SCHEDULED_OPT_IN_KEYS`.

### Five domestic leagues first import review (2026-12-19)

Danish Superliga, Greek Super League, Norwegian Eliteserien, Allsvenskan and Polish Ekstraklasa, each run against a fresh
copy of the live database (`--no-migrate`), reviewed, then imported live together (below).

| League | Matches | Teams | Player lines | Independent check |
|---|---|---|---|---|
| Danish Superliga 2026/27 | 132 (102 finished, 30 scheduled) = 12 teams x 11 home games, the regular season | 12 (4 existing, 8 new) | 3,206, ratings 92.1% | ESPN: 12 of 12 |
| Greek Super League 2026/27 | 182 (97 finished, 85 scheduled) = 14 teams x 13 | 14 (5 existing, 9 new) | 3,050, ratings 91.2% | ESPN: 14 of 14 |
| Norwegian Eliteserien 2026 | 242 (241 finished, 1 scheduled) | 17 (8 existing, 9 new) | 7,490, ratings 91.3% | ESPN: 15 of 17, see below |
| Allsvenskan 2026 | 244 (all finished) | 18 (8 existing incl. Malmo, 10 new) | 7,468, ratings 90.7% | ESPN: 15 of 18, see below |
| Polish Ekstraklasa 2026/27 | 306 (162 finished, 144 scheduled) = 18 teams x 17 | 18 (6 existing incl. Legia, 12 new) | 5,048, ratings 91.2% | football-data.co.uk: 18 of 18 |

All five: 0 held, 0 team links needing review, shots, passes, xG and cards populated for 100 percent of lines, no finished
match with fewer than 11 lines per side, corners and xG for every finished match, maximum minutes 90.

- **Playoffs explain the ESPN gaps.** Eliteserien and Allsvenskan include relegation and promotion playoff matches
  (HamKam v Kongsvinger, Orgryte v Varberg and Ostersund), which Flashscore counts in the season and ESPN's league table
  does not. The mismatching teams are exactly the playoff teams plus the league team that played them; every other
  league team matches.
- **Ekstraklasa has no ESPN feed.** ESPN's `pol.1` returns nothing, so the table was rebuilt from the imported matches
  and compared with football-data.co.uk's `POL.csv` (2026/2027): 162 matches on each side, 18 of 18 teams identical on
  played, goals for, goals against and points.
- **Two duplicates found and fixed with reviewed overrides** (`data/football-team-link-overrides.json`): Malmo FF
  (Flashscore) is Malmo (FBref, UEFA), and Legia (Flashscore) is Legia Warsaw (FBref, UEFA). Without them both would have
  been created a second time. Other near-name hits ("FC" and "Aris") were different clubs.
- The name-free split-club scan after the import finds only the held Feyenoord pair.

**Live import (2026-12-19, 11:44 WAT).** Backed up first (3.5 GB, `quick_check` ok), then run with `--no-migrate`. Result
matches the review exactly: matches 48,301 to 49,407 (+1,106), teams 981 to 1,029 (+48), players +1,511, lines
+26,262; all source matches attached, none held; matches per competition unchanged except the five added; schema version
unchanged (31); `quick_check` and `foreign_key_check` clean; no duplicate matches. All five are now in `SCHEDULED_OPT_IN_KEYS`.

### Finding 15: clubs stored twice, with their matches duplicated (found during the 2. Bundesliga review)

Not caused by this import and not fixed here. Team linking works within one competition and season, so a club that two
sources name differently was created twice when the sources' seasons were imported separately. The duplicate-match
audit earlier in F01 only looked for two matches with the same team ids, so it could not see this.

A scan for matches in the same season, within a day, with the same score and with each side being the same or a
similarly named club in the same country (a one-off script run on a copy of the live database, not committed) found about 1,560
suspected duplicate match pairs in 15 clubs stored twice:

| Competition | Seasons | Suspected duplicate pairs | Clubs stored twice |
|---|---|---:|---|
| Bundesliga | 2021/22 to 2025/26 | 412 | Mainz and Mainz 05; B. Monchengladbach and Monchengladbach; Hertha Berlin and Hertha BSC; Schalke and Schalke 04 |
| Eredivisie | 2021/22 to 2025/26 | 629 | Ajax, Twente, Vitesse, Heracles, Waalwijk, Zwolle, Willem II (short names and full names) |
| Premier League | 2021/22 to 2025/26 | 224 | Leeds and Leeds United; Leicester and Leicester City |
| Serie A | 2021/22 to 2025/26 | 170 | Verona and Hellas Verona |
| Ligue 1 | 2021/22, 2024/25 | 64 | St Etienne and Saint-Etienne |
| UEFA Champions and Europa League | 2020/21 to 2025/26 | 60 | Ajax, Twente |

Examples: the 2021/22 Bundesliga holds 432 matches instead of 306. Each pair is one real match stored as two
canonical matches, one from Flashscore (score only, no player lines) and one from FBref. The scan also flagged 23 K
League 1 and 1 J1 League pairs that are false positives from shared generic words ("Football Club", "Osaka",
"Yokohama") and are not duplicates.

Why it matters: anything that reads a season's matches counts these games twice for the affected clubs (team form,
standings, forecasts, replay). In the Bundesliga sample checked (Mainz) the Flashscore copies have no player lines, so
player history is not doubled there; the other leagues were not checked for that.

#### The merge (applied to live 2026-12-19 10:47 WAT)

The first scan above matched clubs by name, and its generic-word filter hid more splits (AS Roma and Roma, Inter and
Internazionale, PSG, Lyon, Atletico, Betis, PSV, Celtic and others). A second scan ignored names entirely: for every pair
of distinct clubs it counted matches in the same season, on the same side, with the same score, within a day.
Coincidence tops out near 23 for unrelated clubs; 30 pairs scored 34 or more. All 30 are one club under two names. So
Finding 15 covers 30 clubs, not 15. Scores below 30 were checked by name overlap and none was a split. A split club
with fewer than 30 twinned matches would not be found by this scan.

`server/football-team-merge.js` merges 29 of them from an explicit list (`DUPLICATE_CLUB_MERGES`, each a surviving
club and a duplicate). It is not the heuristic. The surviving club has more source identities, then the fuller name,
except Leeds and Willem II, where the short name has equal identities and equal or more matches; the choice only
decides which name is displayed, and a survivor with no country takes the duplicate's. Before any write each pair must
pass an evidence check. Twins are paired one to one (same season, same side, within a day, scores equal when both are
scored, and the opponent is the same club or another copy of one club in this list). In every season where both clubs have finished matches at least 80 percent of the smaller club's matches must
be twinned, with at least 30 twins overall. A match with several possible twins, both clubs carrying an id from the
same source, or a match between the two clubs blocks the pair.

For each pair it moves source ids, aliases, player lines, lineups and team statistics onto the survivor and merges
exactly the validated twin pairs, never a group found by position, so two nearby matches of one club are never
collapsed. The keeper of a twin pair is the match that holds predictions, quotes or odds. Those rows are re-pointed,
never copied, so their ids and timestamps stay, and a unique-key collision aborts instead of dropping one. All pairs run
in one transaction with postconditions (foreign key check, no new duplicate canonical matches, no match left on a
dropped club) and roll back together. `scripts/merge-football-duplicate-clubs.js` is a dry run by default; `--apply`
takes a verified backup first, refuses the 07:30 to 08:30 WAT import window (checked again after the backup) and uses a
plain connection so it cannot run migrations.

**Feyenoord and Feyenoord Rotterdam (resolved 2026-12-19).** One club (209 twinned matches). The two copies of the
2023/24 Europa League playoff second leg against Roma disagreed: 1-1 (FBref) and 5-3 (Transfermarkt, `tm-4243718`).
The match ended 1-1 after extra time and Roma won 4-2 on penalties, so 5-3 is the score plus the shootout. The player
goal lines of both copies add up to 2, and Wikipedia agrees. `SOURCE_SCORE_CORRECTIONS` in
`server/football-team-merge.js` corrects that source row from 5-3 to 1-1, guarded on the stored 5-3, inside the merge
transaction. The planner reads the correction the same way, so the dry run shows the pair as ready. Score fields that
include a penalty shootout remain a data-quality risk for other cup ties.

The survivor lookup now falls back to the duplicate's country. Red Bull Salzburg and Rapid Wien took Austria when
they were merged, so their entries had started to read as missing, which would have stopped every later `--apply`.

Run on a copy of the live database (2026-12-19), all 29 pairs ready, about 170 seconds:

| Table | Before | After |
|---|---:|---:|
| `football_teams` | 979 | 950 |
| `football_matches` | 50,634 | 47,153 (3,481 merged) |
| `football_source_matches`, player lines, lineups, team stats, predictions, quotes, odds, source ids, aliases | unchanged | unchanged |

`foreign_key_check` and `quick_check` clean; no duplicate canonical match groups; every match still has a source match.
Premier League, La Liga and Serie A seasons 2021/22 to 2025/26 now hold 380 matches each (Serie A 2022/23 holds 381),
the Bundesliga 308 (306 plus two playoff matches) and Ligue 1 310 for the 18-club seasons. The second scan on the merged
copy finds Feyenoord only; 74 matches of merged clubs against Feyenoord stay duplicated until that pair is merged,
because their opponent is a copy of a club that is not in the list. Finished matches with no player lines fall because the FBref copy of a match with lines now
merges with the Flashscore copy that had none.

Live application (2026-12-19 10:47 WAT, outside the import window, with a verified backup
`data/backups/app.db-2026-12-19T09-47-02-548Z.db`, `--apply` with a plain connection): the dry run showed all 29 pairs
ready with 3,860 twins. Result matched the rehearsal on the copy exactly: `football_teams` 979 to 950,
`football_matches` 50,634 to 47,153 (3,481 merged); source matches, lines (1,012,695), lineups, team stats,
predictions (1,503), quotes, odds, source ids and aliases unchanged; `foreign_key_check` clean, `quick_check` ok, no
duplicate groups, every match has a source match, schema version still 31. Premier League, La Liga and Serie A
2021/22 to 2025/26 hold 380 matches per season (Serie A 2022/23: 381).

## F05 goal kicks: provider probe (2026-12-18)

The probe ran before any goal-kick support was built (see the capture and market sections below). It asked which
provider exposes goal kicks, at what level and for how much history. About 70 requests to public Flashscore and ESPN
endpoints, no paid providers.

| Level | Source | Result |
|---|---|---|
| Team, per match and per half | Flashscore team statistics feed (`df_st_1_<eventId>`, stat id 20, label "Goal kicks") | Available. Present in 23 of 24 Flashscore-wired competitions on a recent match. |
| Match total | Home plus away from the same feed | Derivable. The halves sum to the match figure (14 = 7 + 7, 7 = 4 + 3 in the recorded match). |
| Player | Flashscore player feed (104 stat types), ESPN (stats and commentary), local FBref export (goalkeeper columns are shot stopping only) | Not available anywhere checked. |

**Coverage by competition** (one recent finished match each). Present: Premier League, La Liga, Serie A, Bundesliga,
Ligue 1, Eredivisie, Primeira Liga, Belgian Pro League, Turkish Super Lig, Scottish Premiership, Austrian Bundesliga,
Swiss Super League, Brazilian Serie A, Argentine Liga Profesional, MLS, Liga MX, Saudi Pro League, J1 League,
Chinese Super League, Champions League, Europa League, Conference League, Nations League. Absent in the sampled
match: K League 1 (throw-ins present).

**History is the constraint.** Goal kicks appear from the start of the 2026/27 season. Every sampled Premier League
match from 2026-08-21 (the first matchday) onward has them, and none of 10 sampled 2025/26 matches (2025-08 to
2026-05) do. Samples from 2021 to early 2026 show none either. Roughly four months of data exist today, so
historical hit rates and backtests for goal-kick markets are thin until more matches accumulate, and the first
backtests can only cover this season.

**Throw-ins** come from the same feed (stat id 18) and are present from 2023 in the samples (absent in the 2021 and
2022 samples), which helps the F07 throw-in markets.

**No independent check on goal kicks.** ESPN has no goal-kick statistic or commentary event, so the counts cannot
be cross-checked. For the same match ESPN agrees with Flashscore on corners (5 and 12), fouls (14 and 9), saves
(5 and 5) and yellow cards (4 and 3). The Flashscore team and player feeds also agree on yellow cards (7).

**Implications for F05**
- Team goal kicks and total match goal kicks are feasible from 2026/27 onward. Player goal kicks stay unavailable,
  as the brief requires, because no provider gives verified per-event attribution.
- A missing label must stay NULL (unknown), not zero. K League 1 shows the label can be absent while other labels
  are present, and the whole feed is absent before 2026/27.
- Capture is built (see below): the parser reads both stats, the writer stores them when the columns exist, and a
  backfill fetches 2026/27 matches that lack them. The columns come from migration 033.
- The team feed omits the "Red cards" label when there were none (ESPN lists `redCards=0` for the same match), which
  is evidence for finding 7's default, from one match.

### F05 team goal-kick capture: built

| Piece | Where |
|---|---|
| Parser: `goalKicks` and `throwIns` per team, NULL when the label is absent | `server/football-team-stats.js` |
| Writer: stores `goal_kicks` and `throw_ins` only when the columns exist, never overwrites a stored value with NULL, picks up a migration applied while the process runs | `server/football-team-stats.js` |
| Backfill: `node server/backfill-football-team-stats.js --goal-kicks [--limit N] [--all-matches] [--cursor DATE,MATCHID]` fetches finished Flashscore matches of seasons 2026 and later where either team lacks goal kicks; does nothing until the columns exist. Matches whose feed omits the label stay eligible, so each run prints `nextCursor`; pass it back as `--cursor` to continue past them | `server/football-team-stats.js`, `server/backfill-football-team-stats.js` |
| Migration | `server/migrations/033-football-team-goal-kicks-throw-ins.sql` |

Ongoing capture needs no new job: newly finished matches already fetch the team statistics feed during the normal
Flashscore import, so they carry goal kicks as soon as the columns exist. The backfill covers matches imported
earlier this season. Matches imported before the season's first goal-kick feed, or that Flashscore never labelled,
stay NULL. Per-half figures are in the feed but are not captured yet; first-half markets (F07) will need them.

**Backfill on live: done.** Migration 033 was applied to the live database on 2026-12-19, and 5,122 matches had goal kicks
stored within the hour. On 2026-12-21, 5,258 of 6,714 finished Flashscore matches from 2026 and later seasons had them.
The rest are mostly matches played before Flashscore began publishing the statistic, plus K League 1, whose feed omits
it. Another full run would mostly repeat requests that return nothing. To fill a specific gap, use
`--goal-kicks --all-matches` with `--limit` and `--cursor`, and respect provider rate limits.

### F05 goal kick markets: built

SportyBet quotes goal kicks at match and team level only. A probe of one upcoming Premier League event found these
market ids (specifier `total=<line>`, outcomes `Over x` and `Under x`); there is no player goal-kick market, which
matches what the data providers can verify.

| SportyBet id | Market | Our market name | Modelled |
|---|---|---|---|
| 900622 | Goal Kicks Over/Under | `goal_kicks_total` | yes |
| 900623 | Home Team Goal Kicks Over/Under | `home_goal_kicks_total` | yes |
| 900624 | Away Team Goal Kicks Over/Under | `away_goal_kicks_total` | yes |
| 900629 | Goal Kicks 1X2 (most goal kicks) | not captured | no |
| 900661, 900663, 900638 | First-half goal kicks | not captured | no, per-half data is not captured |

Throw-in markets exist (ids 900769, 900778, 900779, 900780) and are left for F07.

| Piece | Where |
|---|---|
| Quote capture: the three ids are in `EXTRA_MARKET_IDS`, team markets are stored as team quotes | `server/providers/sportybet-football.js` |
| Forecast: competition home and away mean, scaled by each team's own goal kicks and by the goal kicks its opponents take against it, shrunk toward the mean (5 matches of prior). Dispersion is estimated from the data. Refuses to run, with a reason, below 40 matches in the competition or 3 for a team, and without the migration | `server/football-goal-kicks.js` |
| Probabilities: negative binomial over the forecast, push probability on whole lines, minimum edge 0.08 like cards | `server/football-quote-model.js` |
| Settlement: against the stored team counts, push on equality, skipped when a count is missing | `server/football-market-evaluation.js` |
| Shared SQL time helpers | `server/football-sql-time.js` |
| Migration: adds `goal_kicks_captured_at` | `server/migrations/033-football-team-goal-kicks-throw-ins.sql` |

**Point in time.** The forecast uses a match only if both teams' goal kicks were stored at or before the cutoff,
using `goal_kicks_captured_at`, which is set when a value is first stored or changes. A backfilled value therefore
cannot reach a forecast made before the backfill, and a value with no capture time is excluded. Backtests of this
market are forward only: quotes exist only from when capture starts, and history only from when goal kicks were
captured.

**Not yet claimed as supported.** Migrations 033 and 034 were applied to the live database on 2026-12-19. A read-only
check on 2026-12-21 found 10,516 team rows with goal kicks. It also found goal-kick quotes captured since 2026-12-19:
820 match total, 396 home and 394 away. This file records no forward evaluation of the market. Nothing here is
calibrated. The model is a baseline whose dispersion and shrinkage were set from reasoning, not fitted, and with under
four months of provider history its first real test is the forward evaluation. Treat any edge it reports as untested
until that has run.

**Competition scope.** Goal kick markets are forecast and settled only for league competitions, from one shared rule
(`goalKickCompetitionSupported`), because the provider's match figures may include extra time and SportyBet's
regular-time rule for this market is not verified. A missing count is never read as zero. Cups, and UEFA group
stage matches, get no forecast and no settlement until the rule is confirmed. The forecast also never uses the
fixture being forecast or any match that kicked off after it.

## Stacking evaluation export (audit PR 4, 2026-12-19)

`server/football-stacking-export.js` writes stored pregame forecasts paired with two-sided SportyBet over/under
quotes as JSON lines for `ml/market_stacking.py --sport football --input <file>`. It opens the database read-only,
and `--out` must name a new file, so an export can never overwrite the database or a link to it.

- Nothing is forecast again. Each line's probability comes from the forecast stored at generation time, so later
  data cannot leak in. Forecasts now also store their corner and card count distributions (`lineDistributions`)
  and the goal kick forecast, so every line can be priced from the stored forecast alone.
- Rows from forecasts made before that are marked `probabilitySource: 'pinned'` (corner and card lines, and goal
  lines from any forecast that stored no Dixon-Coles rho); `--frozen-only` leaves them out.
- Only quotes captured within `--max-quote-age-hours` (default 24) and both captured and written to the database
  at or before the cutoff are paired, with both sides from one capture. The write time is the new `imported_at`
  column (migration `034-football-market-quote-imported-at.sql`), which the importer stamps with the database clock. Older
  rows have no recorded write time and are skipped unless `--assume-imported-at-capture` is given; they are then
  marked `importedAtSource: 'captured_at'`. Whole and quarter lines are skipped. Result, BTTS and the one-sided player ladders
  have no over and under pair, so they are not exported.
- The evaluator treats mixed competitions or model versions as a pooled diagnostic. Export one competition at a
  time with `--competition` for gate results.
- Goal lines settle when the result was observed. Corner, card and goal kick counts have no arrival time, so their
  lines take the export time and the evaluator never trains on them early; their forward log loss stays empty
  until team statistics record when they arrived (as migration 033's `goal_kicks_captured_at` does for goal kicks).
- A forecast is used only when its cutoff is at or before generation and generation is before kickoff. Skip
  counts go to stderr; `--include-skips` also writes them as `{skip}` records for the evaluator's coverage counts.

First run on the live database (read-only, before the import time existed, so write time assumed equal to
capture time), 2026-12-19: 1,503 stored forecasts gave 7,019 paired lines across
190 matches on 13 match days. Pooled diagnostics only (35 competition and model groups, far below the 30 day gate):
the model coefficient was negative for total goals (about -0.47) and cards (about -0.86) and about -0.10 for
corners under all three de-vig methods. There is no sign yet that the football model adds information beyond
SportyBet's prices. Goal kicks export nothing until the goal kick columns are applied and quotes are captured.

## Calibration benchmark (audit PR 6, 2026-12-19)

One command exports and evaluates:

    node server/run-football-calibration-benchmark.js --db data/app.db --out report.json --markdown report.md \
      --assume-imported-at-capture

`--assume-imported-at-capture` is needed for quotes written before migration 034 was applied. The wrapper
opens the database read-only and writes only new files. `ml/football_calibration_benchmark.py` runs the evaluator's
audit once per compatible group (market, source, product, competition, model version) and never pools groups.
Proportional, power and Shin de-vig are all reported.

- **Pre-registered primary test** (`ml/football_primary_test.json`, re-registered 2026-12-19): total goals,
  SportyBet standalone, model 2.0, all competitions pooled (`"pool": ["competition"]`, the evaluator's `--pool`),
  power de-vig, raw probabilities, standard errors clustered by match day. It is the only result that can count
  toward the release gate. It replaced a Premier League only registration the same day for feasibility: one league
  plays on only a few days a week and needed most of a season to reach 30 match days. Because pooled results had
  already been read, the new registration looks forward only: `evaluateFrom` is 2026-12-20, and no quote, forecast or match from before it
  counts toward it. Only rows with a recorded quote write time and probabilities from the stored forecast count;
  assumed import times and pinned distributions stay exploratory. The old registration is kept under `supersedes`.
  Change it only with a new date and a reason, never after seeing the new choice's result.
- **Every per-competition group is exploratory**, with Holm-Bonferroni correction across them as one family. The
  pooled primary is outside that family.
- Each group records where its rows came from: frozen or pinned probabilities, recorded or assumed import time,
  and how settlement time was set.

First run on live data, 2026-12-19: 182 groups. The primary group has 30 lines over 2 match days, status
insufficient. No group has more than 6 match days, so no p-value or lower bound exists yet; both need 30 days.
Of the 23 exploratory groups with at least 50 lines, 17 have a negative model coefficient under power de-vig.
A single competition plays on only a few days a week, so the primary test needs most of a season to reach 30
match days.

Pooled diagnostic over the data before the cutoff (exploratory, not the gate): 20 competitions, 792 lines, 10 match
days. Power de-vig gives a model coefficient of -0.32 (-0.32 with equal market weighting). Over 9 forward days, log
loss is 0.4766 for the stack against 0.4643 for the market alone. The confirmatory primary starts empty on
2026-12-20. Pooled total goals gained about 10 match days in two weeks, so it should reach 30 match days in roughly
six weeks.

## Closing-line test (2026-12-19)

`ml/football_closing_line.py` asks whether SportyBet's closing price moves toward the model. The export now carries
each line's closing price (`closeOver`, `closeUnder`, `closeCaptured`: the last pair from the same source after the
paired quote and before kickoff). With power de-vig, it regresses the logit move from the paired price to the close on
the model's logit disagreement with the paired price, clustered by match. It needs no results, so it answers sooner
than the stacking test, but it is exploratory, not a release gate.

    node server/football-stacking-export.js --db data/app.db --out rows.jsonl --assume-imported-at-capture
    python3 ml/football_closing_line.py --input rows.jsonl

First run, 2026-12-19: 3,879 lines with a closing price across 120 matches.

- Slope -0.002 (standard error 0.003).
- The close moved toward the model on 49% of the lines that moved.
- The model's favoured side moved +0.0001 (standard error 0.0002) in fair probability by the close.
- No market family stands out once ten families are compared: corners total t = 1.7, home corners t = -1.9.

The market does not move toward the model. Together with the negative stacking coefficients, the football model shows
no information beyond SportyBet's prices in goals, corners or cards.

## Betfair Exchange benchmark (2026-12-19)

`server/football-sharp-benchmark.js` asks whether SportyBet over/under 2.5 prices that beat the Betfair Exchange price
known at the time are still better than Betfair's closing price. This is an edge from SportyBet's slow price updates,
not from the model. Pinnacle closed its public API on 2025-07-23, so Betfair Exchange is the sharp reference.
football-data.co.uk publishes Betfair prices for free:

- **Pre-closing price:** `BFE>2.5`/`BFE<2.5`, collected Friday afternoon for weekend games and Tuesday afternoon for midweek games.
- **Closing price:** `BFEC>2.5`/`BFEC<2.5`.

The test is registered in `server/football/sharp-price-test.json` before any result using the pre-closing price was
computed. Its rules:

- **Cutoff:** 18:00 UTC on the latest Tuesday or Friday on or before kickoff. Only SportyBet captures from the cutoff to kickoff count.
- **Bet:** the first capture where a side's price times Betfair's pre-closing fair probability is above 1, one bet per match.
- **Value:** each bet's closing value is the price times Betfair's closing fair probability, minus 1.
- **Result:** "review" needs at least 200 bets on at least 20 days with the day-clustered 95% lower bound above 0.
- **Window:** only matches from 2026-12-20 count.

The script opens the database read-only. It downloads the current season's files into a new dated folder under
`data/football-data/betfair/` and writes a new report under `data/football-sharp/`.

    node server/football-sharp-benchmark.js            # download, then report
    node server/football-sharp-benchmark.js --dir DIR  # use files already on disk

An earlier look picked bets using Betfair's closing price, which cannot be known when betting. On that basis 25 of 184
SportyBet prices beat the close by +4.2% on average, but that selection always looks positive. First run with the
registered rule, 2026-12-19, exploratory because every match was before the start date:

- 45 bets on 6 days, mean closing value -1.6% (standard error 1.6%).
- Realised return +21%, which is noise at this size.
- Every SportyBet price against Betfair's close: -4.4% over 374 prices, roughly SportyBet's margin.
- 110 of 145 matches in covered leagues paired. Almost all unpaired matches were played on 2026-12-18 or 19, after the files were last updated.

## Player prop picks removed (2026-12-24)

A read-only check of SportyBet player props, 2026-12-05 to 2026-12-23 (244 finished matches):

- **SportyBet prices:** almost every player prop offers only the "yes" side. Betting every settled price once returns
  -68% (134,294 prices).
- **The app's own picks:** replayed five minutes before kickoff, 649 picks won 16% where the model said 46%, and
  returned -57% (match-clustered standard error 5.5%). Players with 60 or more minutes won 19%, so wrong expected
  minutes do not explain the gap.

The app no longer shows player prop picks: the Predictions card, the ticket builder legs and the Edge screener rows are
gone, and `listFootballPlayerProps` returns projections only. Restore picks only after a model change passes the same
replay. The replay has no confirmed lineups, and SportyBet's settlement rules are not verified.

## Penalty shootout goals in Flashscore scores (2026-12-24)

Flashscore's score for a match decided on penalties credits the shootout winner with one extra goal. The provider stored
that score, so a 1-1 draw read as 2-1. The review of the cup first imports found it: ESPN reported draws where the copy
held one-goal wins.

- **Fix:** the parser removes the extra goal when the feed reports an after-penalties status and a shootout result.
  Extra-time goals stay, as before. Player goal lines never included shootout kicks.
- **Affected rows:** a scan of 40,283 finished Flashscore matches across 147 competition seasons found 94 inflated
  scores. ESPN agreed with 84 corrected scores, contradicted none, and did not list the other 10.
- **Repair:** `scripts/repair-football-shootout-scores.js` applies the reviewed list in
  `data/football-shootout-score-corrections.json`. It is a dry run unless you pass `--apply`.

```bash
node scripts/repair-football-shootout-scores.js --db data/app.db
```

Settlement (`settleFootballPredictions`) grades a stored prediction again when its match score changed. The repair ran on the live
database on 2026-12-25 and corrected all 94 rows.

## Cups, continental, and international first imports (2026-12-24)

Each competition was imported into a copy of the live database, reviewed, and then imported live after a verified backup.
The import added 2,608 matches. `pragma quick_check` passed, with no foreign key errors, duplicate fixtures, or
unattached Flashscore matches.

| Competition | Season | Matches | Player lines | ESPN check of finished matches |
| --- | --- | --- | --- | --- |
| FA Cup | 2026/27 | 418 | 508 | 60 of 60 listed agree |
| EFL Cup | 2026/27 | 92 | 2,759 | 88 of 88 |
| Copa del Rey | 2026/27 | 128 | 1,441 | 120 of 120 |
| Coppa Italia | 2026/27 | 37 | 924 | 33 of 33 |
| DFB-Pokal | 2026/27 | 60 | 1,767 | 56 of 56 |
| Coupe de France | 2026/27 | 186 | 990 | 167 of 169 listed agree |
| Copa Libertadores | 2027 | 16 | 0 | Fixtures only |
| Copa Sudamericana | 2027 | 32 | 0 | Fixtures only |
| AFC Champions League Elite | 2026/27 | 132 | 2,946 | 95 of 95 listed agree |
| CAF Champions League | 2026/27 | 138 | 737 | 114 of 114 |
| Club World Cup | 2025 | 64 | 1,996 | 63 of 63 listed agree |
| UEFA Euro | 2028 | 140 | 0 | Fixtures only |
| World Cup | 2026 | 1,009 | 11,021 | 104 of 104 finals, 899 of 899 qualifiers listed |
| Africa Cup of Nations | 2027 | 156 | 2,951 | 107 of 108 |
| Copa America | 2024 | 32 (already stored) | 0 | Not rechecked after the live import |

Things to know:

- **Coupe de France:** ESPN differs on Reipertswiller v Sundhoffen (6-1 here, 5-1 there) and Tefana v Thionville (0-4
  here, 0-0 there). No third source was checked.
- **Africa Cup of Nations:** the one disagreement is Mauritius v Somalia. Flashscore reports a 0-0 aggregate and a
  Somalia shootout win, so 0-0 is stored; ESPN shows 0-1.
- **Player lines:** many early cup rounds have none in the feed.
- **National teams:** 41 rows in `data/football-team-link-overrides.json` now include the reviewed national team links.
  The database already held some national teams twice before this import, such as Ivory Coast and Côte d'Ivoire.
- **World Cup:** Flashscore renamed the page to `world-championship`, and the config follows it.
- **Scheduled:** the 12 competitions still being played join the daily refresh. The World Cup, Copa America, and Club
  World Cup are over and stay opt-in.

## Season rollover (2026-12-25)

A competition's default Flashscore page is its current season, and it rolls over to the next one on its own. The
provider labelled everything on that page with the configured season, so 2027 fixtures for Allsvenskan, Eliteserien,
the Argentine Liga Profesional, the Brazilian Serie A, and MLS were stored under 2026. The same would have happened to
split seasons in summer 2027. The MLS final of 19 December also stayed `scheduled`, because the page had already moved
on.

- **Season:** the provider reads it from the page heading. Naming a season that the default page no longer shows reads
  that season's own page, and fails if neither page shows it. A current season fetch also fails when the page does not
  state a season. In the daily refresh, one competition's failure does not stop the others, and the run ends in error.
- **Stored matches:** a re-import moves a match to its new season once no source still files it under the old one.
- **Late results:** the daily refresh also reads any other season that still holds a fixture dated in the last 60 days
  and not yet finished.
- **Forecasts:** they read one season's results, so these five leagues start 2027 with no history, as every league does
  in a new season.

The configured `season` in `server/providers/flashscore-football.js` now matters only to backfills, which count back
from it.

## Changed files

- `server/run-football-calibration-benchmark.js`, `ml/football_calibration_benchmark.py`, `ml/football_primary_test.json`,
  `ml/test_football_calibration_benchmark.py`, `test/run-football-calibration-benchmark.test.js` (new; audit PR 6)
- `server/football-stacking-export.js`, `test/football-stacking-export.test.js` (new; audit PR 4)
- `server/football-predictions.js` (forecast stores `lineDistributions` and `goalKicks`), `server/football-quote-model.js`
  (prices lines from the stored distributions and rho), `server/football-market-evaluation.js` (`actualValueFor`)
- `server/football-player-props.js` (null-safe rates, history source and cutoff filters, alias identities, two new exports)
- `server/football-normalize.js` (`normalizeKickoff`)
- `server/football-match-linking.js` (ISO-only canonical kickoff, legacy Flashscore id healing)
- `server/football-integrity-repair.js` (new)
- `server/football-team-merge.js`, `scripts/merge-football-duplicate-clubs.js`, `test/football-team-merge.test.js` (new; finding 15)
- `scripts/repair-football-integrity.js` (new)
- `test/football-integrity-repair.test.js` (new)
- `test/football-match-linking.test.js` (kickoff fixture now ISO)
- `server/football/competition-targets.js` (new)
- `server/football/coverage-audit.js` (new)
- `server/football-normalize.js` (registry built from the P1 targets, `ESTABLISHED_COMPETITION_IDS`)
- `server/providers/flashscore-football.js` (25 opt-in competition configs, `DEFAULT_COMPETITION_KEYS`)
- `server/refresh-flashscore-football.js`, `server/import-flashscore-football.js`, `server/import-transfermarkt.js` (defaults and scope unchanged)
- `test/football-competition-registry.test.js` (new)
- `server/football-team-overrides.js`, `data/football-team-link-overrides.json`, `test/football-team-overrides.test.js` (new; reviewed team link decisions)
- `server/football-import.js` (applies persisted team overrides), `server/import-flashscore-football.js` (`--no-migrate`)
- `test/football-integrity.test.js` (new)
- `test/football-coverage-audit.test.js` (new)
- `test/fixtures/flashscore-card-entries.json` (new, trimmed real payload)
- `docs/football/workstream-progress.md` (new)
- `server/football-team-stats.js`, `server/backfill-football-team-stats.js` (goal kick and throw-in capture)
- `server/migrations/033-football-team-goal-kicks-throw-ins.sql`, `server/migrations/034-football-market-quote-imported-at.sql` (numbered from the football drafts, 2026-12-19)
- `test/football-goal-kick-capture.test.js` (new)
- `test/fixtures/flashscore-team-stats-goal-kicks.json` (new, recorded feed)
- `test/football-team-stats-goal-kicks.test.js` (new)

## Migration requirements

Numbered 2026-12-19, with the user's go-ahead in place of the platform workstream:

- `033-football-team-goal-kicks-throw-ins.sql`: team goal kicks and throw-ins.
- `034-football-market-quote-imported-at.sql`: when each football quote row was written, needed by the stacking export.

Both were applied to the live database on 2026-12-19, together with `032-automation-runs.sql`. The live schema was at
039 on 2026-12-21. Take a backup before you apply further migrations (`openDb` makes one before migrating). New football
drafts still go in `server/migration-drafts/football/`.

## Blockers and integration requests

- Platform: the competition registry (C01) should consume `P1_FOOTBALL_TARGETS` rather than keep a second list.
  The existing `COMPETITIONS` map in `football-normalize.js` is the football-side registry today and would be
  superseded.
- Platform: the `football_competitions.kind` CHECK allows only league, cup, international. The targets fit it.
- The F02 competition probe (2026-12-18) and the goal-kick probe are done (above). Further probes need a go-ahead and must avoid paid providers.

## Next

1. The F01 repair for findings 10 and 11 was applied to the live database on 2026-12-18 (see the runbook above). Finding 15 (clubs stored twice) was merged on live 2026-12-19 for all 30 clubs, Feyenoord included.
2. F02: the leagues and cups in `SCHEDULED_OPT_IN_KEYS` are live and scheduled. Review the next competitions the same way, move each into the scheduled defaults once imported, and look up football-data.co.uk codes for the new leagues.
3. F05: the live database holds goal kicks and goal-kick quotes. Check whether a forward evaluation has run, and run it if not. Then calibrate the forecast's dispersion and shrinkage. Surface the forecast in the UI (`football_predictions` already stores it). Add the first-half and 1X2 goal kick markets (needs per-half capture), and throw-ins (F07).
4. Open F01 items 6 and 7 (zero-minute lines, team red-card default). A reviewed identity migration to merge the stored duplicate players, in coordination with the platform workstream.
