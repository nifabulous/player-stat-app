# Football workstream progress

Branch `feature/football-expansion`, worktree `player-stat-football`. Owner: Claude (football engine and intelligence).
Platform contracts, migration numbering and shared entry points belong to the platform workstream.

## Status

| PR | Deliverable | State |
|---|---|---|
| F01 | Football data integrity | In progress. Audit done, first three defects fixed (below). |
| F02 | Top 30 leagues and priority cups | Target list and coverage audit done. Provider wiring not started. |
| F03 to F13 | Everything else | Not started. |

## F01 audit findings

Storage is already null-safe: `football-import.js` writes missing stats as NULL and its comment says so.
The defects are on the read side and in a few provider assumptions.

| # | Finding | Where | State |
|---|---|---|---|
| 1 | A stat the provider never reported was read as 0 but its minutes still counted as exposure, deflating per-90 rates. Measured: 1.359 shots per 90 against 2.304 for the same player once unreported rows are ignored. | `server/football-player-props.js` `projectPropStats` and the `PROP_MARKET_SPECS` rate functions | Fixed |
| 2 | Player history joined `football_player_lines` without matching `lines_source`, so a match with lines from two sources counted twice. | `batchPlayerHistoryBefore` | Fixed |
| 3 | Player history had no `result_observed_at` cutoff, so a result first observed after the prediction cutoff could feed that prediction. `indexSquadPlayers` already applied the cutoff, so the two paths disagreed. | `batchPlayerHistoryBefore` | Fixed |
| 4 | Legacy API-Football adapter writes `sotf` and `sv` as 0 for every outfield player, a fabricated zero. | `server/providers/api-football.js` | Open. Reachable through `providers/index.js`; confirm it is unused for football before changing. |
| 5 | Flashscore parser reads a stat that appears in the match feed but not for a given player as 0 (`countValue`). Checked against one recorded payload (Hull v Tottenham, 2026-12-14): every stat type listed an entry for all 40 players, including the 8 with 0 minutes, so no player-level gap occurred. One top-flight match only. | `server/providers/flashscore-football.js` | Low risk on this evidence. Re-check on a lower-tier or older match. |
| 6 | A line with no minutes is stored as 0 minutes (`Number(line.counts?.min ?? 0)`), which reads as "did not play" rather than "unknown". Schema has `minutes NOT NULL`. | `server/football-source-adapters.js` | Open. Fix needs a decision: skip the line or add a nullable minutes marker. |
| 7 | Team red cards default to 0 when yellow cards are reported and red is not (`football-team-stats.js`). Player feed evidence says card types come with explicit zeros, but the team stats parser reads a different payload. | `server/football-team-stats.js` | Open. Needs its own recorded payload. |
| 8 | `player_carded` read a missing card column as 0. It now requires both card columns and skips incomplete appearances, like the other markets. Loopkeeper objected to every variant tried over 7 rounds, including contradictory advice on StatsBomb rows; its residual objection is that dropping incomplete rows is a complete-case sample. Evidence gathered 2026-12-18 for the follow-up: (a) the recorded Flashscore player payload lists `CARDS_RED` and `CARDS_YELLOW` for every player with an explicit `"0"`; (b) Flashscore player-line card sums equal Flashscore's own team-stats feed for 9,022 of 9,086 team-matches on yellows and 9,083 of 9,086 on reds; (c) 10 of 10 sampled Premier League matches matched ESPN exactly on yellow and red totals, including 6 with a red card (team totals only, one league); (d) live DB: 420 of 658,136 appearances lack a card column, all from statsbomb (420 of 10,518). fbref and transfermarkt disagree on red cards (47 percent agreement where either shows a red, 11,375 shared matches). The residual complete-case concern is bounded by (d): about 0.06 percent of rows. | `server/football-player-props.js` `player_carded` | Fixed. Residual review concern tracked as a GitHub issue. |

Not yet audited: player identity mappings, duplicate matches, transfers, historical lineup and market timestamps,
season filtering. These are the next F01 items.

## F02 coverage assessment

`server/football/competition-targets.js` lists the 49 P1 targets. `server/football/coverage-audit.js` compares them
with the existing registry, the Flashscore config and the football-data.co.uk code map. "Wired" means a provider config
names the competition. It does not mean data was imported or verified.

| Group | Targets | Registered today | Named by a provider config |
|---|---:|---:|---:|
| Domestic leagues | 30 | 20 | 20 |
| Continental and international | 13 | 8 | 4 |
| Domestic cups | 6 | 0 | 0 |
| Total | 49 | 28 | 24 |

Not registered at all (21): EFL Championship, 2. Bundesliga, La Liga 2, Serie B, Ligue 2, Danish Superliga,
Greek Super League, Norwegian Eliteserien, Allsvenskan, Polish Ekstraklasa, Copa Libertadores, Copa Sudamericana,
AFC Champions League Elite, CAF Champions League, FIFA Club World Cup and all six domestic cups.

Registered but no provider config: UEFA Euro, FIFA World Cup, African Cup of Nations, Copa America.

Flashscore tournament ids and football-data.co.uk codes for the missing competitions have not been looked up.
They must come from the provider, not from memory.

## F05 goal kicks: current state

No goal-kick support exists anywhere in the repo (server, public, docs, tests). A recorded Flashscore player-match
payload (Hull v Tottenham, 2026-12-14, 104 stat types) has no goal-kick type; the nearest are `KEEPER_THROWS_TOTAL`
and `KEEPER_SWEEPER_TOTAL`. That is one match, and the team-level match statistics feed was not probed, so team and
match-total goal kicks are still unknown. Other providers are unassessed. Settle this before any schema work.
Player markets stay unavailable until a provider verifies per-event attribution.

## Changed files

- `server/football-player-props.js` (null-safe rates, history source and cutoff filters, two new exports)
- `server/football/competition-targets.js` (new)
- `server/football/coverage-audit.js` (new)
- `test/football-integrity.test.js` (new)
- `test/football-coverage-audit.test.js` (new)
- `test/fixtures/flashscore-card-entries.json` (new, trimmed real payload)
- `docs/football/workstream-progress.md` (new)

## Migration requirements

None yet. Drafts will go in `server/migration-drafts/football/` for the platform workstream to number.

## Blockers and integration requests

- Platform: the competition registry (C01) should consume `P1_FOOTBALL_TARGETS` rather than keep a second list.
  The existing `COMPETITIONS` map in `football-normalize.js` is the football-side registry today and would be
  superseded.
- Platform: the `football_competitions.kind` CHECK allows only league, cup, international. The targets fit it.
- Provider probes for the missing competitions and the Flashscore team-statistics feed (goal kicks) still need
  outbound requests. One Flashscore player payload was fetched on 2026-12-18 with approval; further probes need a
  go-ahead and must avoid paid providers.

## Next

1. Finish F01: identity mapping, duplicate matches, transfers, lineup and market timestamps, season filtering.
2. Decide findings 4 to 7 with a recorded payload where needed.
3. F02: register the 21 missing competitions, then wire providers only where a real source is confirmed.
4. Goal-kick provider probe.
