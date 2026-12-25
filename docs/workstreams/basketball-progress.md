# Basketball Expansion Workstream Progress (Gemini)

**Branch:** `feature/basketball-expansion`  
**Worktree:** `../player-stat-basketball`  
**Dev Database:** Isolated `:memory:` / `basketball-dev.db` (never live `data/app.db`)

## Deliverable Status

| ID | Deliverable | Status | Notes |
|---|---|---|---|
| B01 | NBA assumptions audit & regression fixtures | Done | Merged in PR #69 |
| B02 | Competition-aware basketball engine | Done | Merged in PR #69 (`competitions.js`, `prediction-generation.js`, `prediction-participation.js`, `team-prediction.js`, `team-context.js`) |
| B03 | EuroLeague provider integration | Done | Merged in PR #71 (`euroleague.js`, `flashscore-basketball.js`, `index.js`) |
| B04 | EuroLeague historical data & identity resolution | Done | Merged in PR #75 (`identity.js`, `history-import.js`, `001_basketball_memberships_and_workload.sql`) |
| B05 | Cross-competition workload intelligence | Done | Merged in PR #76 (`workload.js`, wired into `prediction-generation.js`) |
| B06 | EuroLeague prediction & settlement | Built, not connected | Merged in PR #82 (`settlement.js`, `adapter.js`) |
| B07 | Basketball research & prediction agents | Removed, never connected | Merged in PR #83 (`server/agents/basketball/`) |
| B08 | EuroLeague historical replay & calibration | Removed, never connected | Merged in PR #84 (`server/basketball/calibration.js`, `server/basketball/replay.js`) |
| B09 | Remaining P1 basketball competitions | Done | Merged in PR #86 (`test/basketball-p1-competitions.test.js`). `p1-onboarding.js` was removed because only its test loaded it |
| B10 | Basketball-specific UI | Wired, not surfaced | Scripts wired on demand in PR #136 (Issue #89). No view in `public/` requests `loadAppModule('basketball')` or defines `PSLSportUiRegistry` yet |
| B11 | P2 basketball competition discovery | Removed, never connected | `server/providers/basketball/discovery.js`, `test/basketball-p2-discovery.test.js` |

## B01. Hardcoded NBA Assumptions Audit

1. `server/prediction-generation.js`:
   - `upcomingGames`, `playerHistory` (both queries), `leaguePriorRows`, and `generatePredictions` hardcoded `g.league = 'NBA'` and `league: 'NBA'`.
   - `generatePredictions` run record and `prediction_runs` insert hardcoded `'NBA'`.
2. `server/prediction-participation.js`:
   - `playerParticipation` hardcoded `g.league = 'NBA'`.
3. `server/team-prediction.js`:
   - `calibrateTeamScore` and `calibratedPointForecast` defaulted `leagueAverage = 112` (NBA scoring environment).
   - `availabilityTeamImpact` hardcoded `36` min denominator (`minutesPerGame / 36`, 75% of 48-min NBA regulation).
   - `teamRecentStats` and `projectTeamMatchup` hardcoded `g.league = 'NBA'`.
4. `server/providers/flashscore-daily.js`:
   - `parseFlashscoreCapture` hardcoded `capture.league !== 'NBA'` and returned `league: 'NBA'`.
   - `server/providers/flashscore.js` (`NBA_CODE_NAMES`) is NBA-only fallback; `teamCodes` map already supports arbitrary teams.

## EuroLeague Provider Assessment

- **Flashscore (`server/providers/flashscore.js`, `flashscore-daily.js`)**: Already parses basketball box scores (`min`, `pts`, `reb`, `ast`, `3pm`, `stl`, `blk`, `to`, `pf`, `rating`) without fabricating zeros (`numberOrZero` for `"-"` in box scores). Ready to generalize beyond NBA once `league` is parameterized.
- **ESPN / API-NBA (`espn-schedule.js`, `api-nba.js`)**: NBA-specific endpoints; should remain NBA-scoped.
- **Stake Sportsbook (`stake-sportsbook.js`)**: Supports basketball player/team markets when league identifiers are mapped.

## Migration Requirements

- None in B01/B02 (uses existing `games.league` column with `'NBA'` default). Future EuroLeague/cross-competition tables (`competition_memberships`, `player_workload`) will be staged under `server/migration-drafts/basketball/`.
