# Player Stat Lab

Football and basketball player statistics with opponent splits. Each player has a season line and a split for every
opponent they played. The page reads its data from a small local server. The built-in data is a fictional league,
so the app works before any API key exists. NBA 2026/27 daily imports use a canonical, source-audited game layer;
API-NBA is preferred when configured and a fresh permitted Flashscore capture is the fallback.

Status: the server, page, canonical schema, adapters, fallback isolation, historical backfill, and test suite run.
Live provider access still requires your own configured credentials or a permitted fresh Flashscore capture.

## Requirements

- A Mac with Node.js 22.13 or newer (Node 24 also works). Check with `node -v`.
  To install it, run `brew install node`, or use the installer from nodejs.org.
- Node packages are installed locally with `npm install`. The app uses the pinned Motion runtime for optional
  micro-interactions, with a native browser fallback when Motion is unavailable.

## Run it with sample data

Open Terminal, go to the project folder, then run:

```sh
npm install
npm start
```

Open http://localhost:3000 in your browser. On the first run the app creates `data/app.db` and fills it with the
sample league. Stop the server with Control-C.

To rebuild the sample data from scratch, run `npm run seed`.

## Interaction performance

The browser UI keeps high-frequency work off the current frame: search filters are debounced, repeated renders are
coalesced with `requestAnimationFrame`, and section changes use the View Transitions API when the browser supports it.
Motion `14.14.0` is self-hosted by the local server and adds short pressed-state feedback to controls plus
opacity/translate entrances for opened sections and SVG charts. First-load charts use a longer draw-in to explain the
data; re-rendered charts use a short interruptible update fade and do not replay the full draw. Both Motion and View
Transitions are progressive enhancements, and reduced-motion preferences disable the animations. The shared browser
shell also lazy-loads history, prediction, profile, and Match Center code on first use, then reuses each loaded module
for the rest of the session.

The server runs on one thread, so a slow read delays every other request. `server/read-cache.js` keeps the result of
each expensive read until the database changes. For this reason, a `GET` route must not write to the database: each
write clears every cached result. Results that depend on the current time also have an age limit.

A price capture writes to the database every few minutes, so the slowest reports have a second layer.
`server/background-reports.js` rebuilds them on a worker thread after the writes stop, and pages get the last finished
report without waiting. This covers history, competitions, match datasets, model health, model evaluation, training
readiness, and the football evaluations. These reports can be a few minutes old, and never more than 10 minutes old.
This layer needs Node.js 22.16 or later; on an earlier version, pages wait for these reports. The `x-report-built-at`
response header shows when each one was built. Prices, picks, player props, and the slate always reflect the latest
write.

## Use live data

1. Create a free account at API-Sports and copy your key for each product: API-Football and API-NBA. Both free plans
   allow 100 requests a day.
2. Copy the template and fill in your values:

   ```sh
   cp .env.example .env
   ```

   Open `.env` in a text editor. Set `PSL_FOOTBALL_SOURCE=api-football` if you want football live data, leave
   `PSL_BASKETBALL_SOURCE=auto`, add the keys you have, and set `PSL_FOOTBALL_LEAGUE` to the league id for the
   competition you want. `PSL_BASKETBALL_LEAGUE` defaults to `standard`, the NBA.
3. Pull the data:

   ```sh
   npm run sync
   ```

   To sync one sport only, run `npm run sync -- football` or `npm run sync -- basketball`.
4. Start the server with `npm start` and open http://localhost:3000.

If a key is missing, the sync stops before it sends any request and tells you which variable to set.
Keys are read from `.env` or from the environment. They are never written into the code, the database, the logs or a
request URL. Keys are sent in a request header.

For NBA 2026/27 use the canonical daily importer rather than replacing the live table wholesale:

```sh
npm run import-nba-daily -- --source auto --season 2026
```

With `PSL_API_NBA_KEY` configured, `auto` probes API-NBA and imports fixtures plus new or corrected final games. If the
provider rejects the current season (as free API-NBA plans can), `auto` falls back to the public ESPN NBA scoreboard,
looking back over `PSL_ESPN_LOOKBACK_DAYS` and fetching each completed game's summary box score for player lines. It
also imports upcoming fixtures, then uses a fresh sanitized Flashscore capture configured in
`PSL_FLASHSCORE_CAPTURE` only if the ESPN fallback fails. Results are promoted into the canonical database and any
matching predictions are settled in the same run. If no fallback source is available, the command fails honestly and
keeps the last good database state. The existing hoopR and Flashscore historical snapshots remain separate and are
never deleted.

On a successful non-dry-run import, the command also starts a non-blocking prediction cycle for the next local
calendar day (`Africa/Lagos` by default). Its JSON result includes `prediction.targetDate`, `prediction.runId`, and
the generated row count. Set `PSL_TIMEZONE` to change the calendar timezone; `--date YYYY-MM-DD` remains an explicit
override.

### How many requests a sync uses

Live data needs one request per finished match, plus a few lists.

- Football: one for the team list, one per team for the squad (ages), one for the fixture list, and one per finished
  match. A 20-team league with 380 matches needs about 402 requests, so a first full sync takes about five days on a
  free plan.
- Basketball: one for the team list, one for the game list, and one per finished game. A full NBA regular season is
  1,230 games, about fourteen days on a free plan.

Every response is saved in the database. A later run only asks for what is new, so you can run `npm run sync` each day
and the data fills in. When the daily limit is reached, the sync stops, keeps what it has and says so. Run it again
the next day. `PSL_DAILY_REQUEST_LIMIT` sets how many requests one day may use.

Each completed prediction is settled with minutes, PTS, REB, AST, 3PM, and PRA. The result also records whether the
player played or was a DNP, including the provider reason, so a played zero is not mistaken for a missed game. The
Predictions view's Model scorecard shows which stat is performing best and which is missing most; the Predictions view
also shows the latest ESPN injury table. The daily injury snapshot is available through
`GET /api/injuries?season=2026/27` and is fed into upcoming-game availability evidence.

### Canonical daily operations

All canonical timestamps are stored in UTC. The scheduled automation runs at 08:00 `Africa/Lagos` and invokes the same
command shown above. Manual catch-up and reconciliation use the same validation path:

```sh
npm run import-nba-daily -- --source auto --season 2026 --dry-run
npm run import-nba-daily -- --source auto --season 2026 --date 2026-11-24
npm run import-nba-daily -- --source auto --season 2026 --positions-only
npm run import-nba-daily -- --source espn-schedule --season 2026
npm run backfill-nba-canonical -- --dry-run
npm run rebuild-basketball-history -- 2026/27
```

For the pregame pass, the running app starts a guarded five-minute market-capture loop when a Stake API key or
official access token is configured. It captures Stake at T−24 hours, T−1 hour, T−15 minutes, and T−5 minutes (closing),
while the T−1 and T−15 passes refresh availability and predictions. Each pass is separately claimed, so a delayed tick does not create
duplicate prediction runs. The CLI remains available for manual runs and external schedulers:

```sh
npm run market-capture-cycle -- --season 2026/27
npm run market-capture-cycle -- --season 2026/27 --tolerance-minutes 10 --dry-run
```

The lower-level one-hour pregame command remains available for a manual refresh. It selects only scheduled NBA games
whose tipoff is one hour away by default (a ten-minute matching window), imports the latest Stake snapshot, optionally
imports Odds API moneylines when `PSL_ODDS_API_KEY` is configured, refreshes ESPN availability, and regenerates
predictions only for the selected games:

```sh
npm run pregame-cycle -- --season 2026/27
npm run pregame-cycle -- --season 2026/27 --lead-time-minutes 60 --window-minutes 10 --dry-run
```

The cycle is safe to repeat: market captures remain immutable, a completed game window is claimed by a cycle key, a run
with no games returns `no-games`, and provider failures are reported as warnings while the remaining stages continue.
If Stake or Odds API imports no player lines, prediction regeneration is skipped and the cycle remains retryable. If a
forecast run produces forecasts but no priced recommendations, the cycle reports the empty selection ledger as a warning
and remains retryable instead of being marked complete.
The in-process loop skips overlapping runs and disables itself when no Stake credential is configured; the one-hour lead
time is a selection rule, not a fixed clock time. External cron/systemd/container scheduling is still supported.

### Non-NBA basketball SportyBet markets and results

Non-NBA basketball uses match and team totals instead of player props. The direct SportyBet basketball capture normalizes
full-game, regulation-time, first-half, second-half, and quarter over/under lines. It also keeps the period and overtime
scope in the stored market payload. Enable the five-minute scheduler with `PSL_SPORTYBET_BASKETBALL_DIRECT=true`:

```sh
npm run sportybet-basketball-capture -- --competition EuroLeague --season 2026/27 --capture-window t1
npm run sportybet-basketball-capture -- --competition "Spanish Liga ACB" --season 2026/27 --dry-run
```

Each run first maps recognized SportyBet tournament labels to the configured basketball competitions and imports upcoming
events as scheduled canonical games. This bootstrap keeps direct capture usable for leagues that do not have another
fixture provider. The capture then matches events to canonical games by UTC tipoff and normalized home and away team
names, and writes the resulting two-sided lines to `market_lines` so the existing market routes can read them.

If SportyBet refuses one game, the capture skips that game and still saves prices for the others. The result has the
status `completed-with-warnings` and lists each skipped game under `failures`, and the command exits with code `1`. The
server log names the request that failed with the SportyBet code and message. After three requests in a row without an
answer, the capture stops and tries again on the next scheduled run.

SportyBet also limits how often a client asks (HTTP `429` or code `19411`). The first rate limit ends the capture and
pauses SportyBet requests for basketball and football, including requests from the commands. The pause starts at 15
minutes, doubles up to one hour while the limit lasts, and returns to 15 minutes after SportyBet answers. To stay under
the limit, the scheduler works in two kinds of run. When a capture window is due, the run asks only about the games in
that window. Otherwise, it asks about at most 15 games: games within two hours of their start, then more distant games
that it has not asked about for 30 minutes, longest wait first. A distant game can therefore wait longer than 30 minutes
while capture windows are due.

Historical basketball imports focus on results. A Flashscore basketball capture can be imported without odds:

```sh
npm run import-basketball-results -- --file ./basketball-capture.json \
  --league EuroLeague --season 2026/27
npm run import-basketball-results -- --provider euroleague --season 2026/27
```

A default import never rewrites a stored final result. If a final game has no player lines, the import adds the player
lines and period scores from a source whose teams and score match the stored game. If they differ, the import adds
nothing and lists the game under `playerLineConflicts`. Use `--refresh-final` only when you want the incoming source to
overwrite final results.

The server can also add EuroLeague player lines on a schedule. Set `PSL_EUROLEAGUE_LINES_DIRECT=true` and restart the
server. The import runs at startup and then every six hours. Set `PSL_EUROLEAGUE_LINES_INTERVAL_MS` to change the
interval. The season is `2026/27` unless you set `PSL_BASKETBALL_RESULTS_SEASON`.

Each scheduled run reads the season schedule and fetches box scores only for finals that have no player lines. It does
not import upcoming games, and it never overwrites a stored final result. A game with a missing, unreadable, or
inconsistent box score does not stop the other games. The server log names these problems, and the next run tries the
affected games again:

- `EuroLeague player-line import skipped`: the box score request or the game failed.
- `EuroLeague player lines not added`: the box score disagrees with the stored teams or score.
- `EuroLeague player-line import failed`: the whole run failed, for example because the schedule request failed.

The `npm run import-basketball-results` command still stops when one box score is unusable.

Flashscore also exposes results and upcoming fixtures for the configured non-NBA competitions. Use the automated
results refresh for historical backfills and repeatable daily updates:

```sh
npm run refresh-basketball-results -- --competition chinese-cba --season 2026/27
npm run refresh-basketball-results -- --competition euroleague,french-lnb-elite --season 2026/27 --dry-run
```

The results refresh stores final scores and scheduled fixtures. It does not invent player box scores or period scores.
Rerun it safely; unchanged final games are skipped while new observations remain auditable.
If one game cannot be saved, the refresh rolls back only that game, saves the others, and reports
`completed-with-warnings` with the provider game ID. The server log names each skipped game.
Enable the optional in-process refresh with `PSL_BASKETBALL_RESULTS_DIRECT=true`; it runs every six hours by default.
Set `PSL_BASKETBALL_RESULTS_INTERVAL_MS` to change the interval and `PSL_BASKETBALL_RESULTS_COMPETITIONS` to limit
the competition keys. NBA remains on the API-NBA daily importer.

Final scores and quarter scores are stored separately in `basketball_period_scores`. Missing period scores remain missing;
the importer never derives them from a final score.

#### NCAA school names

NCAA names match only when they are the same after punctuation and accents are removed. An extra word names another school
or campus, such as `New Mexico State`, `Penn State Berks`, or `Rhode Island Anchormen`. An NCAA name from SportyBet that
carries a mascot therefore creates a separate team instead of joining the Flashscore one.

Imports made before this rule can hold several schools on one team. List the changes with a dry run, which opens the
database read-only:

```sh
node scripts/repair-basketball-school-identity.js --db data/app.db
```

The repair moves each team ID and game side to the school named in the stored Flashscore payload. It writes nothing when
the plan lists a blocker, such as a player line on a merged team. `--apply` backs up the whole database first, so check
free disk space, and it refuses to run from 07:30 to 08:30 WAT:

```sh
node scripts/repair-basketball-school-identity.js --db data/app.db --apply
```

#### One game per fixture

SportyBet fixtures attach to the game that the results source lists, so the final score reaches the SportyBet prices.
The fixture sync matches in this order:

1. A SportyBet match ID that is already bound keeps its game.
2. Both club names match, after the reviewed names in `server/basketball/reviewed-team-names.js`.
3. One club name matches a results-source game with a tip time within 15 minutes. NCAA games skip this step.

A SportyBet club ID applies only within its competition. SportyBet `LNB Elite 2` is the French second division, so the
sync skips it. When a game stays `scheduled` because two names differ, add the pair to the reviewed names.

To repair games that were already split, start with a dry run, which opens the database read-only:

```sh
node scripts/repair-basketball-fixture-duplicates.js --db data/app.db
```

The repair moves the duplicate's sources and prices to the results game and marks the duplicate `cancelled`.

The repair also collapses a game that is `final` twice, once from the results source and once from another source. It
keeps the row with the player lines, gives it the reviewed club, and cancels the other row. It reports a blocker and
changes neither row when the scores differ, home and away are swapped, or both rows hold player lines.

The repair deletes nothing. `--apply` backs up the whole database first, so check free disk space, and it refuses to run from 07:30 to
08:30 WAT:

```sh
node scripts/repair-basketball-fixture-duplicates.js --db data/app.db --apply
```

## Over 3PM Specialist and AI Insights

The Over 3PM Specialist (`v6`) generates odds-free, shadow-only `3PM` projections for upcoming NBA games with
240-minute team reconciliation, game-scoped injury checks, and measurable per-minute teammate-absence splits.
Evaluation runs automatically inside `runAgentShadowWorkflow` and appears above the fold in **AI Insights > 3PM**.

For architecture details, API endpoints, and offline evaluation commands, see
[docs/three-pm-specialist.md](docs/three-pm-specialist.md). For contributor and agent workflow requirements, see
[AGENTS.md](AGENTS.md).

### Points, Rebounds, Assists, Steals, Blocks and Turnovers specialists

Six more shadow-only, odds-free specialists share one model and one page layout with 3PM and Personal Fouls. Open
**Specialists** and choose a stat. The first line of every section shows the age of the latest run, and marks the run
**Out of date** once every game in it has started. The six have no accuracy record yet, so the page says so and has no
Performance section for them.

`runAgentShadowWorkflow` runs the six after Personal Fouls and stores one run for each stat. They follow the Personal
Fouls rules: nothing runs when the head analyst is blocked, and a run covers only games that have not started. A failure
in one stat does not stop the others. To run one stat by hand:

```sh
npm run agents:run -- --agent points
```

`GET /api/agents/basketball-specialists?stat=points&season=2026/27` returns the latest run, and `POST` starts one.
Add or change a stat in `server/agents/basketball-stat-specs.js` and in the `AGENTS` list of
`public/app/specialist-model.js`. A test keeps the two in step.

The result includes a lineup status. It stays `unavailable` until a confirmed NBA lineup provider is configured, so the
model never treats an inferred starter as confirmed.

Player recommendations now require a fresh attached prop line. Forecasts remain visible for research, but the recommendation
guard blocks stale or missing markets, zero/DNP-heavy recent participation logs, explicit outs, and low play probability.
Football result recommendations keep every comparison for audit while marking at most one mutually exclusive 1X2 side and
one total side as recommended per fixture.

Each successful daily promotion also reconciles unique same-team provider name formats (including suffixes, reordered
names, and reviewed overrides) and settles completed forecasts that have canonical final-game lines. If a player has no
box-score row but ESPN reports the player out on the same day, the forecast is settled as a DNP with the injury reason;
otherwise it stays pending rather than being guessed as a zero. The JSON summary includes `settledPredictions` and
`identityReconciliation`; ambiguous identities remain unresolved for review. Dry runs and failed imports report zero
settled predictions and do not alter the prediction ledger.

Identity review is available through the no-store endpoint below. It shows provider player IDs, canonical candidates,
team context, appearances, and the resolution confidence. Use `resolution=unresolved` for items needing review or
`resolution=name-team` to audit aliases reconciled by the safe exact-name/team rule:

```sh
curl 'http://localhost:3000/api/identity-review?provider=espn-schedule&season=2026%2F27&resolution=unresolved&limit=500'
```

Basketball team logos are imported separately from the public ESPN NBA team feed and matched through the canonical
team aliases. The Teams view shows the logo when available and initials when it is missing or fails to load:

```sh
npm run fetch-team-logos -- --season 2026/27
```

The read-only logo list is also available at `GET /api/team-logos?sport=basketball`. The fetch records the provider,
source URL, capture time, and original payload in `team_logos`; it does not overwrite team statistics.

Before the first schema migration, the importer creates a timestamped copy under `data/backups/`. Import runs,
provider payload hashes, corrections, fallback links, unresolved identities, and warnings are retained in the canonical
tables for audit. Recovery is non-destructive: preserve the last good database, inspect the failed run, and rerun after
fixing the provider or capture input.

The normal (non-dry-run, non-positions-only) daily command also runs the learning handoff after settlement. It rewrites
the settled training export at `data/exports/prediction-training-2026-27.jsonl`, validates it with
`ml/validate_training_data.py`, and, once the readiness gate is open, trains the local challenger with
`ml/train_challenger.py`. The challenger report and artifact are written to
`data/models/challenger-2026-27.json` and `data/models/challenger-2026-27-artifact.json`. The command summary exposes
`learning.status` as `waiting`, `retained`, `eligible`, or `failed`; a learning failure is recorded and logged but does
not roll back a successful canonical import. Set `PSL_PYTHON_BIN` when Python is installed under a different command.

### Market-aware predictions and team models

Bookmaker lines are an optional, auditable input. The app does not scrape Stake, call private browser endpoints, or place
bets: import a provider-neutral snapshot into `market_lines`, keeping `capturedAt` before the forecast cutoff. The
importer stores both sides of a line, removes the two-way overround, and adds model probability, edge, expected value,
and stale-line flags to the forecast feature snapshot. A line is stale when it is after the cutoff or more than 36 hours
old by default. Each player forecast also reports market coverage as unavailable, available, or stale, so an empty market
table is not mistaken for a no-edge result. Missing odds stay null and never become a fabricated pick. Stake
catalogue and match responses are cached in the existing `api_cache` table, so repeating the command inside the cache
window does not spend another public request. A 429 response honors the provider's retry hint, persists a provider
cooldown in the same cache, and blocks the next scheduler attempt before it reaches Stake; no credential or response
body is exposed.

The preferred free market source is Stake's documented read-only Sportsbook API. Without a key, the public catalogue and
match feed are limited to four requests per hour, so the importer intentionally makes only three requests (sports,
tournaments, and one selected tournament matches page) and does not paginate or fan out into per-match player-prop calls. A sportsbook
key in `PSL_STAKE_API_KEY` is sent only as `X-API-Key`; an official Stake API token in `PSL_STAKE_API_TOKEN` is sent as
`x-access-token`. These are separate authentication modes. Neither token is logged or persisted by the importer. Never
use a browser session cookie as a substitute. When a browser export or keyed response includes props, the same normalizer accepts those player, team-total, spread, and over/under rows from a saved JSON capture:

```sh
npm run import-stake -- --season 2026/27
npm run import-stake -- --season 2026/27 --date 2026-11-28 --dry-run
npm run import-stake -- --season 2026/27 --file ./stake-capture.json
npm run import-stake -- --season 2026/27 --capture-window t24 --captured-at 2026-11-27T01:00:00.000Z --file ./stake-capture.json
```

The same Stake importer supports football match markets. It selects the Soccer sport and named tournament, matches
events to canonical football fixtures, and stores 1X2, total-goals 2.5, and handicap prices in `football_match_odds`:

```sh
npm run import-stake -- --sport football --tournament "Premier League" --season 2026/27 --capture-window t24
npm run import-stake -- --sport football --tournament "Premier League" --season 2026/27 --file ./stake-football-capture.json
```

For a saved SportyBet capture, use the same normalized event shape with explicit provenance so its prices remain
separate from Stake:

```sh
npm run import-stake -- --sport football --provider sportybet --bookmaker sportybet \
  --tournament "Premier League" --season 2026/27 --file ./sportybet-football-capture.json
```

SportyBet can be read from its public, unauthenticated football feed using browser-like request headers; no account token
or browser cookie is stored. A saved capture file remains supported for replay/audit, and Stake is the fallback if the
SportyBet feed is unavailable. Each football price retains its capture timestamp and is eligible for a forecast only when
captured no later than that forecast's cutoff.

When Stake credentials or SportyBet direct reads are enabled, the running server checks football fixtures in the same five-minute scheduler as
NBA markets. SportyBet snapshots are preferred; Stake is the transparent fallback when the public feed is unavailable. It captures each canonical football competition with scheduled fixtures at T−24 hours, T−1 hour, and closing; the T−1 pass also
refreshes the public FPL availability snapshot for Premier League players, settles completed football forecasts, and
regenerates only the selected fixtures using the newly captured prices. The default competition is Premier League; set
`PSL_FOOTBALL_ODDS_COMPETITION` or run the focused command manually:

```sh
npm run football-market-capture-cycle
PSL_FOOTBALL_ODDS_COMPETITION="La Liga" npm run football-market-capture-cycle
# Manual immediate SportyBet capture for the next 24 hours, regardless of T−24/T−1 timing.
npm run sportybet-football-capture -- --hours 24
```

By default the capture loop discovers every competition with scheduled canonical fixtures. Use a comma-separated
`PSL_FOOTBALL_ODDS_COMPETITIONS` value when you want an explicit multi-league pass, for example
`Premier League,La Liga,Bundesliga`; each league is still matched only to its own canonical fixtures. Set
`PSL_FOOTBALL_ODDS_ALL_LEAGUES=false` to keep only the named default competition. If an explicit
`PSL_FOOTBALL_ODDS_SEASON` is not set, the loop resolves the active canonical season from scheduled fixtures instead of
reusing a stale API-Football import season. FPL refresh failures are recorded as warnings and do not discard a valid
odds capture or suppress the match prediction.

The event-detail markets are stored separately from the three forecast lines in `football_market_quotes`, preserving
SportyBet source IDs, selection text, line/specifier, entity type, player/team identity, odds, and snapshot time. Read
them with `GET /api/football/market-quotes?matchId=...&market=player_goals` (or filter by `market`, `entityType`,
`entityKey`, `bookmaker`, and `limit`). Detail responses are not written to `api_cache` by default.

Settled market-family evaluation is available through the read-only endpoint below. It scores BTTS, total goals, team
goals, corners, and cards from immutable quotes and canonical match/team stats. Missing corners or cards evidence is
reported as skipped, never as zero. The response also reports flat-stake ROI and opening-to-close price movement (CLV),
which are descriptive diagnostics rather than staking instructions:

```sh
curl 'http://localhost:3000/api/football/market-evaluation?competition=Premier%20League&season=2026%2F27'
curl 'http://localhost:3000/api/football/market-evaluation?market=corners_total&season=2026%2F27'
```

Football prediction evaluation also returns reliability buckets, Brier scores,
and a threshold-readiness flag for result, totals, and BTTS probabilities.
Thresholds remain unchanged until a family reaches the settled-sample gate;
one small slate cannot silently rewrite the model rules.

The read-only canary report combines due capture windows, settled calibration,
and market evidence before recommendations are enabled:

```sh
npm run football-market-capture-cycle -- --dry-run
curl 'http://localhost:3000/api/football/canary?competition=Premier%20League&season=2026%2F27'
```

Capture-window labels (`t24`, `t1`, and `closing`) are retained in each imported row's audit payload and can be used
to compare opening, one-hour, and closing prices without changing the forecast cutoff rules. A saved browser capture
is still the supported path for full Stake player props when the public catalogue response does not include them.

The Odds API remains an optional moneyline-only fallback when a free key is already available:

```sh
npm run import-odds-api -- --season 2026/27
```

Both importers write only normalized, immutable rows. Every line is tagged with a scope: `player`, `team`, or `game`;
existing rows are backfilled from their entity ids when the scope migration runs. Forecasts expose the latest pre-cutoff
player comparisons plus shared `featureSnapshot.gameMarkets` and `featureSnapshot.teamMarkets` context. Game snapshots
include moneyline and game-total lines; team snapshots include team totals and future-compatible spread fields. The local
challenger consumes line/price features from all of these scopes as optional `game_market_*` and `team_market_*` inputs;
negative handicap lines are retained as valid sportsbook values, and the rolling champion remains unchanged until a
time-safe challenger proves an improvement.

Read-only research endpoints are available for integrations and the Predictions view:

```text
GET /api/markets?gameId=<id>&scope=player&playerId=<id>&before=<ISO timestamp>
GET /api/markets/history?gameId=<id>&scope=player&playerId=<id>&market=points
GET /api/team-predictions?gameId=<id>&season=2026/27&cutoff=<ISO timestamp>
GET /api/same-game-multi?legs=<URL-encoded JSON>&iterations=10000&seed=1
GET /api/same-game-multi?gameId=<id>&season=2026/27&before=<ISO timestamp>&legs=<URL-encoded JSON>
POST /api/ticket-plan {"legs":[...]}
GET /api/predictions/streaks?sport=basketball&season=2026%2F27&date=YYYY-MM-DD&scope=player&metric=points&mode=strong
```

`/api/markets/history` returns the immutable capture sequence plus opening, latest, and pre-tip closing snapshots,
line movement, and two-way price movement. Closing-line value compares the exact entry side and line with the same line
in the pre-tip closing capture, or with the main line if the capture no longer offers it. It is tracked separately from
player outcome accuracy. For the full rule, see [market integration](docs/market-integration.md).

The Predictions → Streaks tab is a read-only evidence surface for the latest 20 eligible NBA games. It supports player
and complete team aggregates for points, rebounds, assists, threes, turnovers, blocks, P+R, P+R+A, A+R, S+B, and
personal fouls; first-quarter points is player-only because the canonical team aggregate is not reliable. DNPs,
postponed games, future games, and non-positive-minute rows are excluded, while a played zero remains a miss. The tab
shows the canonical threshold hit rate separately from the selected slate's Stake line, model estimate, and exact-line
history. Stake history needs at least five pre-game snapshots; pushes are excluded from over and under rate
denominators, and missing or post-start captures are labelled unavailable or stale. Streaks do not change forecast
generation, recommendation gates, or the prediction ledger.

Team projections combine pre-cutoff season-to-date points, opponent points allowed, and team box-score counts for
3PM, steals, blocks, and turnovers. They now also apply a bounded, auditable adjustment when a player who contributed
in the last five team games is reported out or questionable; a long-term absence outside that sample is not subtracted
again. The response exposes the adjustment metadata and the latest cutoff-aware moneyline/match markets. The slate shows
those team/match estimates when evidence exists. The SGM route is
research-only: with `gameId`, legs that include `playerId` and `metric` learn a shrunk pairwise Gaussian-copula
correlation from settled box scores known before `before`; this supports negative teammate correlations and falls back
to the supplied leg defaults when the sample is thin. It reports joint probability/fair odds; it never multiplies legs
independently or submits a wager.

Milestone A is research infrastructure. It does not create guaranteed picks or place bets; every edge, ROI, and ticket
output remains an auditable research signal.

### NBA player game logs and Match Center

The live canonical NBA dataset also exposes read-only detail routes:

```text
GET /api/players/<canonical-player-id>/games?season=2026/27&limit=50&offset=0
GET /api/games/<canonical-game-id>
```

The player route returns newest-first appearances, recent form, provider-reported points, box-score counts, team/opponent
context, and previous/upcoming fixtures. The game route returns the home/away player lines, scores, selected provider, and
distinct source URLs. Missing values remain `—`, explicit zeroes remain `0`, and non-final fixtures do not invent player
statistics. These detail views are NBA/basketball-only and read canonical match rows; football profiles remain summary-only.
Aggregate-only historical snapshots keep their existing summary views and do not produce synthetic game rows.

The 2026/27 basketball roster positions are verified from Basketball-Reference and imported as a higher-priority
position source. The current read model includes the 50 roster players that were missing from the game-stat dataset,
even when they have no box-score line yet. To repeat the import with the supplied worksheets:

```sh
npm run import-basketball-positions -- --verified /path/to/basketball_positions_verified_2026-27.csv \
  --missing /path/to/players_missing_from_app.csv --season 2026/27
npm run rebuild-basketball-history -- 2026/27
```

Match Center uses those real roster positions for role context, then assigns starters to tactical slots. A duplicate
position can fill an adjacent slot when needed (for example, a second C can occupy PF); an unknown starter uses the
first open slot for that game. The court, inspector, and side-by-side roster columns label that tactical assignment
separately from the player's verified position, without changing the canonical roster record.

The Match Center detail also exposes pre-game team context. `game.teamContext.home` and `.away` contain completed-game
coverage, points per game, points allowed per game, and attack/defence ranks calculated before the fixture; the current
fixture is never included in those ranks. `game.availabilitySummary` counts stored availability evidence by status, while
`sourceMeta` identifies the selected provider and fetch time. The UI shows these values above team totals and repeats the
source/freshness in the lineup header so a stale roster is visible instead of being silently treated as current.

The lineup is interactive: court markers and the matching Starter/Bench/Unavailable roster row share the same player key,
keyboard focus works on both, and selecting either side opens the same inspector. `C` stays in the literal centre of each
team half; duplicate verified roles use a tactical adjacent slot (for example, `C · PF`) without changing the canonical
role. The compact-court control changes density without changing positions. Portraits are lazy-loaded, DNP and played-zero
outcomes remain distinct, and reduced-motion users retain the same information without transitions.

Player profiles also expose the prediction audit trail for the live canonical NBA dataset:

```text
GET /api/predictions/history?sport=basketball&season=2026/27&playerId=<canonical-player-id>&limit=100
```

Each row keeps the model/version, matchup, forecast range, actual outcome, and signed error together. The response also
includes player-level MAE/RMSE/bias and interval coverage, recent error rows, per-model scorecards, and same-fixture
model disagreement when distinct versions overlap. Pending forecasts, played zeroes, and DNP outcomes are represented
separately; DNP rows are retained but excluded from performance errors.

The profile displays the same information as a selectable signed error trend for Minutes, PTS, REB, AST, 3PM, PRA, or
the default PTS/PRA pair, alongside a sample-aware model-health readout. These are descriptive monitoring views; they do
not promote a model or turn an estimate into a betting guarantee.

The Predictions tab also has a daily research slate that groups the latest forecast run by fixture. It shows the upcoming
matchup, home/away scores and status, team attack/defence ranks and PPG proxies, top projected player lines, availability
flags, and settled versus pending actuals. Forecast rows include Minutes, PTS, REB, AST, 3PM, and PRA estimates with the
selected range and the Actual directly below it. The `Why?` panel explains rolling-form averages, projected minutes,
team attack/defence context, prior-season weight, opponent history, availability, and the evidence score. No betting line
or edge is invented: those fields only appear when a market feed is explicitly imported. The same bounded view is available
to integrations through:

```text
GET /api/slate?sport=basketball&season=2026/27&date=2026-11-25&limit=100
```

Omit `date` to use the first forecasted date in the latest run; `availableDates` lets a client build a date selector.

Model monitoring is available through the same Predictions view and the health endpoint:

```text
GET /api/predictions/health?sport=basketball&season=2026/27
```

It reports the active Champion's settled coverage, MAE, bias, interval calibration, recent-window error, training-data
gate, and the local Python Challenger report when one exists. `healthy`, `watch`, `blocked`, and `waiting` are evidence
states; they do not promote a model automatically.

Market recommendations are availability-gated. A player forecast remains visible for analysis when an injury report says
`out`, but its recommendation list is empty; questionable players are also blocked when modeled play probability is below
85%. This keeps the scorecard honest about DNP risk instead of turning a good statistical edge into an unusable bet.
Personal-foul forecasts carry a minimum-observation flag and a wider sparse-sample interval, because foul data is still
thin and the historical coverage has not earned narrow confidence.

### Prediction evaluation and training export

Generate the transparent Node baseline with:

```sh
npm run predict -- --sport basketball --season 2026/27 --horizon 2
npm run predict -- --sport basketball --season 2026/27 --date 2026-11-28
```

The rolling command forecasts the next limited horizon for each team. The no-date CLI now targets tomorrow in the
configured local timezone; use `--date YYYY-MM-DD` for a complete explicit daily slate. It deliberately includes every scheduled Match Center fixture on that date, even when a player has no eligible
history yet. The Predictions slate also starts from canonical fixtures, so a scheduled game is visible with zero
forecasts rather than disappearing.

The Predictions tab reports cumulative season coverage and error metrics across all runs. Its metric readout separates
Minutes, PTS, REB, AST, 3PM, and PRA cards before the detailed scorecard; MAE is the average absolute miss, bias is the
signed average miss (positive means the player beat the forecast), and range hit rate is the share of played outcomes that
landed inside the selected range. The same cumulative response exposes a Champion-versus-Challenger comparison and
scope-aware market-family hit rates; neither view promotes a model or changes thresholds automatically. Settled outcomes are available
for a versioned Python/ML training export:

```sh
npm run export-prediction-training -- --sport basketball --season 2026/27 --format jsonl
npm run export-prediction-training -- --sport basketball --season 2026/27 --format csv --output data/exports/nba-2026-27.csv
npm run audit:prediction-integrity -- --season 2026/27
npm run validate-ml-data -- --input data/exports/prediction-training-2026-27.jsonl
npm run train-challenger -- --input data/exports/prediction-training-2026-27.jsonl --output data/models/challenger-2026-27.json --model-output data/models/challenger-2026-27-artifact.json
```

The same evaluation response includes `marketProfitability` (all fresh quoted sides) and `strategyMarketProfitability`
(only explicitly recommended sides): flat-stake wins, losses, pushes, turnover, profit, ROI, and yield for each market
and side. DNPs are counted separately and do not become losses. The health endpoint exposes
`calibrationWarmup`, including the settled-row count and readiness of the core V6 calibration metrics; until each core
metric reaches 50 played outcomes, point corrections and intervals remain conservative.

`audit:prediction-integrity` is the deterministic publication gate. It compares forecast recommendations with recorded
selection-ledger identities, flags post-cutoff quotes, duplicate keys, unresolved players, and missing settlements, and
exits nonzero when the latest run is not safe to publish. The same report is available at
`GET /api/predictions/integrity`.

The first agent slice is deliberately deterministic and read-only:

```sh
npm run agents:integrity -- --season 2026/27
```

It records an idempotent execution in `agent_runs` and wraps the integrity report as a blocked or completed agent result.
External AI providers are not required for this agent.

Run the agent control surface on demand without changing production predictions:

```sh
npm run agents:run -- --agent all --season 2026/27
npm run agents:run -- --agent critic --season 2026/27 --hours 24
npm run agents:run -- --sport basketball --competition NBA --agent all --season 2026/27
npm run agents:run -- --sport football --competition "Premier League" --agent all --season 2026/27
npm run stake:agent-job -- --season 2026/27 --capture-window t1
```

Agent executions are scoped by sport and competition in `agent_runs`. The football adapter runs the shared integrity and
post-game agents and reports basketball-only agents as explicit skips, so a multi-sport command never masquerades as a
successful run for the wrong sport. Explicit competition scopes run only agents whose loaders filter that competition;
other agents return an explicit not-scoped skip until their loaders are upgraded. The Stake job refreshes forecasts after player-market capture, runs the shadow
workflow, and stores an immutable shortlist snapshot. The daily import and market scheduler also invoke the shadow
workflow automatically when enabled.

For point-in-time backtesting, replay a raw historical snapshot into an isolated in-memory canonical database. This
does not modify the live database and writes schema-v3 settled rows with pre-tip-off features:

```sh
npm run replay-predictions -- --season 2025/26 --dataset-id 7 --output data/exports/prediction-replay-2025-26.jsonl
npm run replay-predictions -- --season 2026/27 --output data/exports/prediction-replay-2026-27.jsonl
```

The historical replay normalizes date-only hoopR timestamps, excludes the target game from its own features, and
leaves unavailable historical injury, market, starter, Q1-points, and foul fields missing rather than fabricating them.
The replay output can be passed to the same validator and challenger trainer to create chronological folds before
promoting any new model.

Forecast ranges already use point-in-time residual widths. Once a metric has at least 50 settled rows for the selected
model version, the same residual calibration also applies a bounded bias correction to the point estimate. The stored
forecast exposes both the raw estimate and the adjustment, so recent over- or under-calling can be audited without
silently rewriting history.

The app shows a candidate as a bet only after a market check. See
[Market check for picks](docs/pick-market-check.md).

For research tickets, `/api/ticket-plan` filters out stale, unpriced, low-probability, low-edge, and negative-EV legs. It
also rejects every leg that fails the market check. It
returns singles first, caps combinations at two or three legs, keeps same-game groups player-distinct, limits one leg per
player by default, and prefers one leg per game for a multi-game candidate. The response includes a flat-stake research
risk summary and never submits a wager.

The Predictions view can turn eligible legs into a SportyBet checklist through the read-only `POST /api/ticket-export`
endpoint. The export includes direct event links, exact market and selection labels, line, odds, capture time, grouped
legs, and explicit rejection reasons. Manchester United fixtures are removed before export. Missing event IDs, stale or
suspended lines, ambiguous markets, and invalid odds remain rejected rather than guessed. Open each link, verify the
current displayed line, and use **Book Bet** only if desired; the app never uses **Place Bet** or submits a cash stake.

The browser operator sequence is:

1. Refresh the imported SportyBet lines and prediction ticket plan.
2. Open the SportyBet ticket panel and refresh the checklist.
3. Open each direct event link and match the displayed market, selection, line, and current price.
4. Remove or resolve any rejected leg before relying on the ticket.
5. Use **Book Bet** for a booking code if needed. No stake is entered by the app.

### Football point-in-time replay

The canonical football tables have an isolated replay exporter. It walks finished matches in chronological order, uses
only the source selected for each match, and builds player, opponent, team-strength, rest, home/away, and prior-lineup
features from earlier matches. The target match is added to rolling state only after its row is written, so its outcome
cannot leak into its own features. Provider-missing stats remain `null`. Prior lineup appearances, starts,
unused-substitute rate, last known lineup role, and lineup rest are included; the replay bridges provider-specific
player ids conservatively with normalized source-team and player names. Football still does not have a reliable
historical DNP or future expected-lineup feed.

Run a bounded competition export first:

```sh
npm run replay-football -- --competition "Premier League" --from-season 2020 \
  --output data/exports/football-prediction-replay-premier-league-2020-26.jsonl
npm run validate-football-replay -- \
  --input data/exports/football-prediction-replay-premier-league-2020-26.jsonl
npm run train-football-challenger -- \
  --input data/exports/football-prediction-replay-premier-league-2020-26.jsonl \
  --output data/models/football-challenger-premier-league.json \
  --model-output data/models/football-challenger-premier-league-artifact.json
```

Use `--from` and `--to` for an output window while earlier matches remain available as warm-up history.
`--lead-time-minutes` controls the cutoff before kickoff and `--rolling-window` controls the recent-match window.
Existing non-empty exports are protected; pass `--replace` when intentionally regenerating one. The schema-v1 export is
a research/training artifact only. It does not create prediction-ledger rows or change the live football read model.

### Forward football availability

The public FPL snapshot is exposed as point-in-time availability context for upcoming football work:

```sh
curl 'http://localhost:3000/api/football/availability?season=2026%2F27&cutoff=2026-11-28T20:00:00.000Z'
curl 'http://localhost:3000/api/football/availability?season=2026%2F27&teamId=TEAM_ID'
```

Each player row includes a normalized `available`, `questionable`, `out`, or `unknown` status, the reported chance
of playing, news, snapshot freshness, and a historical lineup signal (`starter-likely`, `rotation`, or `bench-likely`).
The historical signal is not a confirmed future XI: `starterStatusBasis` is `historical-lineups` until a lineup provider
publishes the actual team sheet. Missing or stale snapshots remain visible in the response.

Confirmed team sheets are exposed separately when a canonical match has a provider lineup captured before the requested
cutoff. The response keeps the provider, capture time, starters, used substitutes, and unused substitutes explicit:

```sh
curl 'http://localhost:3000/api/football/lineups?matchId=MATCH_ID&cutoff=2026-11-28T20:00:00.000Z'
```

Flashscore refreshes request the public match-detail team sheet only inside the configured pre-kickoff window. A missing
or rate-limited team sheet never invents a starting XI and leaves the prior database state intact.
The validator requires 50 rows with measured minutes, goals, and assists, reports sparse optional targets such as
shots-on-target and ratings, and never treats those missing provider fields as zero.
The trainer is chronological and research-only: on the current Premier League export it improves goals and assists
against the replay's rolling baseline, but is worse for minutes and is not promoted. Availability/DNP modeling and a
production football prediction ledger are intentionally separate from that player-level trainer.

### Forward football match predictions

The production football path now creates a separate match-level prediction ledger from the canonical current-season
tables. It uses a time-safe rolling team-form window and a Poisson score model to produce expected goals, 1X2, over/under
2.5, and both-teams-to-score probabilities. Completed rows can be settled and evaluated without changing the source
match tables. The first version is deliberately research-only: it does not place bets, and a market recommendation is
only marked available when a bookmaker snapshot exists before the forecast cutoff.

Refresh a competition, then generate the next slate (the default date is the next local calendar day):

```sh
npm run refresh-flashscore-football -- --competition=premier-league --days=14 --lineup-hours=4
npm run predict-football -- --competition "Premier League" --season 2026/27 --date 2026-12-05
```

The command settles finished matches first and is idempotent for the same competition, season, cutoff, and model
configuration. Read the current slate and evaluation summary from the running server:

```sh
curl 'http://localhost:3000/api/football/predictions?competition=Premier%20League&season=2026%2F27'
curl 'http://localhost:3000/api/football/predictions/evaluation?competition=Premier%20League&season=2026%2F27'
```

The current Flashscore refresh supplies fixtures and results; bookmaker prices are imported separately through the Stake
or capture workflows above. Until that import runs, football market fields remain `null` and no betting edge is emitted.
This is intentional: missing prices must not become fabricated odds or picks. Football match predictions are shown in
Match Center, and each forecast now carries point-in-time FPL availability coverage (`tracked`, `out-risk`, `stale`, or
`unknown`) for auditability. Availability is not yet converted into player-impact xG adjustments because the public FPL
feed does not provide a reliable pre-match XI or player-value model; that adjustment remains gated until validated.
Player-level football projections remain a separate research/training track until lineup and availability coverage is
validated.

### NBA challenger handoff

The scheduled NBA daily import invokes the basketball export, validation, and challenger commands automatically after it settles
new outcomes. Training remains gated and non-promoting: `waiting` means the settled-data threshold is not met,
`retained` means a challenger report exists but has not passed promotion gates, and `eligible` is evidence for a later
review rather than an automatic champion switch.

Only rows with recorded actuals are exported. The export preserves the pre-tip-off feature snapshot, forecast ranges,
confidence, model version, timestamps, and actual minutes/PTS/REB/AST/3PM/PRA. Python/ML is intentionally gated until
there are enough settled outcomes for a time-based challenger evaluation; the Node rolling-form model remains the
baseline until a challenger beats it on error and calibration. The challenger uses a fixed, auditable ridge model and
evaluates configurable chronological walk-forward folds against the rolling-form baseline. It reports fold sizes,
leakage checks, and game-level bootstrap confidence intervals for MAE deltas, but never silently replaces the active
model. The defaults are three minimum training groups, three folds, and 1,000 bootstrap samples; override them with
`--minimum-train-groups`, `--walk-forward-folds`, and `--bootstrap-samples`. Use `--strict` in automation when a
failed validation gate should stop the job.

The rolling-form model uses possession-adjusted team context derived from the existing player counts (`FGA + 0.44 * FTA +
turnovers`), including pace, offensive/defensive rating, turnover rate, true shooting, and three-point rate. It falls
back to the season-to-date points-per-game context when a team does not have complete counts. Displayed intervals also
use point-in-time residual calibration once a metric has at least 50 settled, played outcomes recorded by the forecast
cutoff; DNPs and outcomes recorded later are excluded. Calibration widens the interval and applies the bounded residual
bias correction described above; raw estimates and adjustments remain visible in the forecast ledger.

Current-season forecasts also carry a leakage-safe prior from the previous NBA season when raw hoopR game logs are
available. Re-import the completed 2025/26 release with `npm run import-hoopr -- 2026 all`; the prior reader keeps that
history isolated from the live 2026/27 canonical tables, matches players by normalized name and team evidence, and
decays its weight to zero after six current-season games. The prior is capped at 35% of the estimate and is exposed in
each feature snapshot so the Python challenger can measure whether it actually improves the baseline. Aggregate-only
historical snapshots remain available for comparison but do not become training rows.

The Predictions tab and `GET /api/predictions/training-readiness` show the same gate. Use `--strict` with the Python
validator in automation to fail closed until every common stat has at least 50 settled rows and the export has no
duplicate ids or cutoff-time violations.

## Import licensed historical data

Historical snapshots live beside the current live season; importing one never replaces the dashboard's live `players`
and `teams` tables. The first phase accepts a normalized JSON file so a source-specific adapter can be added without
mixing provider schemas into the app. You are responsible for having permission to use the source and for preserving
its required attribution.

Run:

```sh
PSL_DB=/tmp/player-stat-history.db npm run import-history -- test/fixtures/historical-football.json
```

The file must contain `sport`, `source`, `competition`, `season`, a `teams` array, and a `matches` array. Each match
has an `id`, `date`, two team ids, and player `lines`; each line has `playerId`, `name`, `teamId`, `pos`, an optional
numeric `rating`, an optional provider-reported `points` total, and a `counts` object. Count names must be the app's football or basketball keys (for example,
football uses `apps`, `min`, `g`, and `a`; basketball uses `gp`, `min`, `fga`, `fgm`, `reb`, and `ast`). Missing
provider stats may be omitted or set to `null` and remain missing in the imported snapshot. See the complete small
fixture at `test/fixtures/historical-football.json`.

Imported snapshots can be listed at `GET /api/history` and read by id with `GET /api/history?id=...`. The dashboard's
Dataset selector switches between the live source and any imported snapshot available for the selected sport.

### Import a real NBA season from hoopR

The SportsDataverse publishes versioned, public `nba_stats_player_game_logs` CSV releases. The command downloads one
release and imports it into the isolated history table; it does not spend API-Sports requests and does not replace the
live basketball season:

```sh
npm run import-hoopr -- 2025 all
```

The argument is the season's ending year, so `2025` means NBA 2024/25. Use `regular` or `playoffs` instead of `all`
to import one season type. The source release does not include player positions, so imported players retain an explicit
unknown position rendered as `—` until reliable roster evidence is added. Check the source's terms and required attribution before
publishing imported data.

The current database also includes a Flashscore web snapshot for NBA 2026/27. It contains 257 finished games through
24 November 2026, with team scores, player points, box-score counts, and age backfills. It is a partial in-progress
season snapshot, not a complete 1,230-game regular season. Flashscore match rows do not expose a reliable position,
so those imported players retain `—`; they are not silently classified as small forwards. Four source rows currently display a PTS value that does not
reconcile with the displayed shot components; the importer preserves Flashscore's PTS for points-based metrics and
uses the component formula only when a provider does not supply PTS.

### Import historical football from StatsBomb Open Data

The football historical adapter targets the public StatsBomb match, lineup, and event archives. The dashboard is
currently seeded with these snapshots:

- La Liga 2019/20 and 2020/21
- UEFA Euro 2020
- FIFA World Cup 2018 and 2022
- African Cup of Nations 2023
- 1. Bundesliga 2023/24
- Ligue 1 2021/22 and 2022/23
- Copa America 2024 and UEFA Euro 2024

Import another open competition/season by passing its StatsBomb ids. For example, the FIFA World Cup 2018 archive is
competition `43`, season `3`:

```sh
npm run import-statsbomb -- 43 3
```

It downloads the public match, lineup, and event JSON files, then stores derived player/opponent splits beside the
current API-Football season. Pass a different StatsBomb competition and season id when that open dataset is available.
The open archive is selective, so it is not a complete league-by-league 2020–2026 feed. It currently gives us recent
snapshots for La Liga, Ligue 1, and the Bundesliga, but not recent Premier League or Serie A seasons. Adding those
with StatsBomb requires another compatible source; the FBref/worldfootballR importer below fills that gap when its
release contains the requested season. The dashboard keeps each
imported competition as a separate historical dataset. The source does not provide every app field directly: shots
outside the box, expected assists, and non-goalkeeper shots-faced/saves remain missing rather than being guessed. If
you publish analysis, credit StatsBomb and follow the [open-data attribution terms](https://github.com/hudl/open-data/blob/master/README.md?plain=1).

### Import FBref/worldfootballR Big Five match history

The worldfootballR project publishes pre-scraped FBref advanced match tables for the Big Five leagues. Import a
season with the country code, tier, and FBref season-end year:

```sh
npm run import-fbref -- ENG 1st 2025 "Premier League"
```

The importer joins the summary, passing, defense, miscellaneous, and goalkeeper tables into per-match player lines,
then stores opponent splits in the isolated history table. It supports `ENG` (Premier League), `ESP` (La Liga), `GER`
(Bundesliga), `ITA` (Serie A), and `FRA` (Ligue 1). The public release can be incomplete for a season, so the
dashboard reports actual match coverage rather than treating missing matches as zero. See the
[worldfootballR data releases](https://github.com/JaseZiv/worldfootballR_data/releases) and respect FBref's usage
terms before redistributing the downloaded tables.

The current database includes the release's 2024/25 snapshots for all five leagues. Their imported match coverage is
Premier League 239, La Liga 220, Bundesliga 180, Serie A 228, and Ligue 1 180; these are the rows available in the
public release, not estimates of the full fixture counts. The release also has partial 2025/26 snapshots, which are
stored separately with their actual coverage: Premier League 40, La Liga 41, Bundesliga 27, Serie A 30, and Ligue 1
36 matches.

### Compare historical seasons in the dashboard

Open the `History compare` tab, choose two to six imported datasets, then filter the player table and select a
metric. The comparison matches players by normalized name and keeps each dataset's club in the row, so transfers can
be followed across seasons. The backing endpoint is `GET /api/history/compare?ids=29,30`; it returns compact player
totals without replacing the selected live dataset.

### Backfill older Big Five seasons from the frozen FBref archive

Direct FBref scraping can be blocked by Cloudflare, so older complete match history is imported from the public
[pannadata FBref release](https://github.com/peteowen1/pannadata/releases/tag/fbref-latest). The archive contains
player-match summary, passing, defense, misc, and keeper parquet tables. Install the `duckdb` CLI, download those
five parquet assets plus `metadata.parquet` into `data/fbref-pannadata/`, then convert the 2020/21–2023/24 seasons:

```sh
scripts/export-pannadata-fbref.sh data/fbref-pannadata data/fbref-pannadata/exported
npm run import-fbref -- --dir data/fbref-pannadata/exported/ENG_2024 --source fbref-pannadata ENG 1st 2024 "Premier League"
```

The importer accepts `--dir` for local CSVs and `--source` for provenance. The current database includes all 20
top-five snapshots from 2020/21 through 2023/24 (7,230 regular-season matches total). The importer removes
promotion/relegation playoff legs that the frozen archive mixes into a few league files, while retaining the source
rows in the local archive for traceability. The existing worldfootballR release snapshots remain available for 2024/25
and partial 2025/26. The checked-in R helper
`scripts/backfill-fbref.R` remains available for environments where FBref permits direct requests; it pauses between
pages and reuses completed stat files.

### Import current-season football from Flashscore

The Flashscore adapter imports normalized finished matches, upcoming fixtures, and player appearances for the current
season of twenty configurable domestic competitions: Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Brazilian
Serie A, Eredivisie, Primeira Liga, Argentine Liga Profesional, Belgian Pro League, Turkish Super Lig, Saudi Pro League,
MLS, Liga MX, J1 League, K League 1, Chinese Super League, Scottish Premiership, Austrian Bundesliga, and Swiss Super
League. Champions League and Nations League are included as additional international competitions. It keeps this source
in historical snapshots, so it does not replace the configured live API-Football dataset. Flashscore match pages and feeds
remain the provenance; raw provider responses are not stored.

Run the full configured set:

```sh
npm run import-flashscore-football
```

Run one competition, or do a small validation import first:

```sh
npm run import-flashscore-football -- --competition champions-league
npm run import-flashscore-football -- --competition mls --max-matches 5
```

The import is safe to repeat: the database replaces the same `(sport, source, competition, season)` snapshot. A match
score is retained even when Flashscore has not published its lineup/statistics feed yet; scheduled fixtures are also
retained with a `scheduled` status and no invented score. Player-history and aggregate views use only appearances with
recorded minutes. `--no-player-stats` is available for a score-only diagnostic run.

### Daily Flashscore refresh and historical backfill

The football refresh is scheduled to run every day at 08:00 Africa/Lagos. It refreshes all 22 configured competitions
(the 20 domestic leagues plus Champions League and Nations League), reuses older player lines, and rechecks the latest
three days so late corrections are picked up. Run it manually with:

```sh
npm run refresh-flashscore-football -- --days 3
# Also capture Flashscore team sheets during the four hours before kickoff (the default).
npm run refresh-flashscore-football -- --days 3 --lineup-hours 4
```

The five-season backfill command covers the 20 domestic leagues. The completed broad pass imports the historical
fixture and score layer for the five seasons before the current season; it does not overwrite API-Football or existing
FBref/hoopR snapshots:

```sh
npm run backfill-flashscore-football -- --no-player-stats
```

Player-stat feeds are provider-dependent and substantially slower for historical seasons. Fill a competition/season
with detailed player lines when needed, for example:

```sh
npm run backfill-flashscore-football -- --competition premier-league --seasons 2024/25 --player-stats
```

The historical URL convention is season-specific; the importer validates each page before saving the snapshot. See the
[Flashscore archive scraper](https://apify.com/incognito_mode/flashscore-league-archive-scraper) for the public URL
pattern used by the adapter.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `PSL_FOOTBALL_SOURCE` | `sample` | `sample` or `api-football` |
| `PSL_BASKETBALL_SOURCE` | `auto` | `auto`, `api-nba`, `flashscore-web`, or `sample` for the legacy sync |
| `PSL_API_FOOTBALL_KEY` | none | API-Football key. Needed for `api-football`. |
| `PSL_API_NBA_KEY` | none | API-NBA key. Needed for `api-nba`. |
| `PSL_FOOTBALL_LEAGUE` | none | API-Football league id. Needed for `api-football`. |
| `PSL_FOOTBALL_SEASON` | current season | Season start year, for example `2026` for 2026/27 |
| `PSL_BASKETBALL_LEAGUE` | `standard` | API-NBA league name |
| `PSL_BASKETBALL_SEASON` | current season | Season start year |
| `PSL_FLASHSCORE_CAPTURE` | none | Fresh sanitized capture file used by the permitted fallback path |
| `PSL_ESPN_NBA_BASE_URL` | ESPN scoreboard URL | Public ESPN scoreboard fallback endpoint |
| `PSL_ESPN_NBA_SUMMARY_BASE_URL` | ESPN summary URL | Public ESPN box-score endpoint used for completed games |
| `PSL_ESPN_SCHEDULE_DAYS` | `14` | Future calendar days fetched by the ESPN fallback |
| `PSL_ESPN_LOOKBACK_DAYS` | `3` | Completed-game calendar days fetched before the run date |
| `PSL_ESPN_INJURIES_URL` | ESPN NBA injuries URL | Daily injury snapshot endpoint; failures do not discard completed-game imports |
| `PSL_DAILY_REQUEST_LIMIT` | `90` | Requests allowed per UTC day |
| `PSL_FETCH_TIMEOUT_MS` | `20000` | Maximum time for one outbound provider request; redirects are rejected |
| `PSL_PYTHON_BIN` | `python3` | Python executable used by the daily learning handoff |
| `PSL_PYTHON_TIMEOUT_MS` | `600000` | Maximum time for each Python validation or training step; a hung run is killed and recorded as a failed learning cycle |
| `PORT` | `3000` | Port for the local server. The server listens on 127.0.0.1 only. |
| `PSL_DB` | `data/app.db` | Database file |
| `PSL_USAGE_LOG` | none | File that records which screens the browser opens, one line per screen and hour, plus the ticket planner, ticket export, slip check, and Analyst chat. Off when unset. Read it with `node server/usage-log.js <file>`. |
| `PSL_FOOTBALL_ODDS_COMPETITION` | `Premier League` | Football competition captured by the automatic odds loop |
| `PSL_FOOTBALL_ODDS_PROVIDER` | `sportybet` | Preferred football odds source; SportyBet direct feed, then saved capture, then Stake |
| `PSL_SPORTYBET_DIRECT` | `true` | Enable the read-only public SportyBet football feed |
| `PSL_SPORTYBET_BASKETBALL_DIRECT` | `false` | Enable direct SportyBet basketball market capture in the five-minute scheduler |
| `PSL_BASKETBALL_RESULTS_DIRECT` | `false` | Enable the six-hour Flashscore basketball results refresh |
| `PSL_BASKETBALL_RESULTS_INTERVAL_MS` | `21600000` | Interval for the optional basketball results refresh |
| `PSL_BASKETBALL_RESULTS_COMPETITIONS` | all non-NBA P1 | Comma-separated Flashscore basketball competition keys |
| `PSL_EUROLEAGUE_LINES_DIRECT` | `false` | Enable the scheduled EuroLeague player-line import |
| `PSL_EUROLEAGUE_LINES_INTERVAL_MS` | `21600000` | Interval for the scheduled EuroLeague player-line import |
| `PSL_SPORTYBET_BASE_URL` | `https://www.sportybet.com/api/ng` | SportyBet public feed base URL |
| `PSL_SPORTYBET_COUNTRY` | `NG` | Country header used for the SportyBet feed |
| `PSL_SPORTYBET_OPER_ID` | `2` | Public web client operation id |
| `PSL_SPORTYBET_TIMELINE_HOURS` | `24` | Upcoming-hour horizon fetched by the automatic cycle |
| `PSL_SPORTYBET_CAPTURE_FILE` | none | Saved normalized SportyBet football capture file |
| `PSL_SPORTYBET_CAPTURE_DIR` | none | Directory containing `{competition-slug}.json` SportyBet captures |
| `PSL_SPORTYBET_EXTRA_MARKETS` | `true` | Capture SportyBet BTTS, double chance, handicaps, corners, cards, correct score, and player markets into `football_market_quotes` |
| `PSL_FOOTBALL_ODDS_ALL_LEAGUES` | `true` | Discover every canonical competition with scheduled fixtures |
| `PSL_FOOTBALL_ODDS_COMPETITIONS` | none | Optional comma-separated explicit football competition list |
| `PSL_FOOTBALL_ODDS_SEASON` | auto | Optional odds season override; otherwise resolved from canonical scheduled fixtures |
| `PSL_FPL_URL` | FPL bootstrap URL | Optional public FPL availability endpoint used at T−1 |
| `PSL_FPL_REVIEW_PATH` | `data/repairs/...` | Review file for FPL players that cannot be linked safely |

The Predictions API returns a bounded page (`limit=100` by default) plus `pagination.total`, `offset`, and `hasMore`.
The browser requests more rows on demand; integrations should advance offsets in page-sized increments and stay within
the server's 10,000-row offset guard. `data/backups/` and `data/retention-archive/` are recoverable generated storage,
while exports/models/output and Playwright state are ignored by git. See
[`docs/operations/full-review-remediation.md`](docs/operations/full-review-remediation.md) for the complete runbook.

## How the numbers are built

The database stores counts and, where the provider supplies it, the authoritative basketball points total. For each
player and each opponent it keeps one row of counts, such as goals, shots and minutes. The season line is the sum of
those rows. Per-90 figures, percentages and percentiles are worked out from the counts; PPG, true shooting, and
points-based basketball metrics prefer the provider's PTS total when it is available, with the count formula as a
fallback.

A stat the provider does not supply is stored as missing and shown as a dash. It is never shown as zero. For live
football data this includes shots outside the box, expected goals, aerial duels and shots faced on target. Live data
also has no six-season trend, and basketball has no recent form. The page explains these gaps where they appear.

## Tests

```sh
npm test
npm run architecture:check
npm run performance:smoke
```

The tests check that the sample league matches the snapshot taken before the backend existed, that each player's
season totals equal the sum of their opponent splits, the mapping from saved API responses, the daily request limit
and caching, missing-key refusal, and the HTTP routes. The saved responses in `test/fixtures` follow the providers'
documented shapes. They are not captured from the live APIs.

`package-lock.json` is checked in so `npm ci --ignore-scripts` can reproduce the dependency tree. The performance
smoke command measures the main JSON endpoints and reports both transfer size (after Brotli/gzip) and decoded size;
it needs the local server running on port 3000. It also enforces generous latency and payload budgets so accidental
regressions are visible in CI or during local tuning.

## What is not tested yet

- The provider mapping has not run against a live API, because no keys were available. The first live sync is the
  real test. Check the summary it prints, then compare a few players with the provider's website.
- API-Football pass accuracy is read as a count of accurate passes. If a response gives a percentage instead, the
  code converts it when the value is higher than the pass total. Check pass completion on a known player.
- API-Football positions come as `G`, `D`, `M`, `F` or as full names. Basketball positions use official evidence first,
  reviewed overrides second, Flashscore profile/roster evidence third, and an explicit unknown otherwise. Unknown
  positions render as `—` and do not erase general player metrics.
- Basketball minutes are rounded to whole minutes per game.
- Football ages come from the current squad list, so an age is missing until that team's squad has been fetched.
  API-NBA live ages are not fetched yet; the Flashscore 2026/27 historical snapshot includes profile-age backfills.
- Football replay rows represent recorded appearances and now include prior lineup-role evidence where a lineup source
  is available. They still do not include a provider-backed historical DNP or future expected-lineup feed, so a future
  football player-prop model must treat forward availability as a separate missing feature.

## Project layout

- `public/index.html`: the page. It reads `/api/dataset` and draws everything in the browser.
- `docs/architecture.md`, `scripts/check-architecture.js`: ownership boundaries and the file-size guard. Browser
  and prediction behavior is split into focused modules; new code must stay within the budget.
- `scripts/storage-report.js`, `scripts/storage-retention.js`: disk/backup visibility and recoverable retention. Run
  `npm run storage:report` before large imports; review `npm run storage:retention:dry-run`, then use an explicit
  `--apply --keep N --target /exact/path/to/old.db` only when you approve moving that backup into the archive.
- `server/market-line-repeats.js`: of a run of one unchanged basketball price, the importer keeps the first capture, the
  latest capture and one capture every six hours. It also keeps capture-window rows, the last row before tip-off and
  rows a pick was priced from. `npm run storage:prune-quotes` reports how many stored rows the same rule removes. Back
  up the database and stop the server before you add `-- --apply`, which deletes them and compacts the file.
- `public/interaction-scheduler.js`, `public/motion-adapter.js`: dependency-free scheduling and the optional Motion
  integration used by the page.
- `server/index.js`: the local web server and the JSON API.
- `server/http-response.js`: Brotli/gzip negotiation, ETags, conditional responses, and static/API cache policy.
- `server/sync.js`: `npm run sync`. Pulls live data, or refreshes sample data.
- `server/import-nba-daily.js`: canonical NBA daily fixtures/results import with API-NBA selection and clean fallback.
- `server/providers/espn-injuries.js`, `server/injury-reports.js`: daily ESPN injury snapshots and upcoming-game availability evidence.
- `server/predictions.js`, `server/run-predictions.js`: versioned rolling-form forecasts, settlement, evaluation, and
  player-scoped forecast/actual/error history.
- `server/prediction-history.js`: isolated prior-season NBA game-log aggregation used as a decaying forecast feature.
- `server/prediction-training.js`, `server/export-prediction-training.js`: settled-outcome training export for the future
  Python challenger model.
- `server/prediction-replay.js`, `server/replay-predictions.js`: isolated point-in-time replay of raw NBA game logs for
  leakage-safe backtesting and larger training samples.
- `server/football-prediction-replay.js`, `server/replay-football-predictions.js`: point-in-time football feature and
  target replay from the canonical football tables.
- `server/football-availability.js`: point-in-time FPL availability, historical lineup-role context, and confirmed
  team-sheet reads for upcoming football fixtures.
- `ml/validate_football_replay.py`: dependency-free schema, cutoff, duplicate, and target-coverage gate for football
  replay exports.
- `ml/train_football_challenger.py`: dependency-free ridge challenger with chronological folds for appearance-
  conditional football targets; it never auto-promotes.
- `ml/validate_training_data.py`: dependency-free Python readiness/quality gate for JSONL or CSV training exports.
- `server/backfill-nba-canonical.js`, `server/rebuild-basketball-history.js`: normalize historical NBA matches and
  rebuild the legacy dashboard read model.
- `server/migrations.js`, `server/canonical-store.js`, `server/promote-nba-batch.js`: versioned schema, provenance,
  import runs, validation, and atomic promotion.
- `server/import-run-policy.js`: shared incremental-import change decisions and read-model rebuild policy.
- `scripts/performance-smoke.js`: repeatable endpoint timing, compression-size, and budget check used after backend
  changes. The served page fingerprints local assets so versioned JS/CSS can be cached immutably; the native
  ES-module/bundler migration is deliberately deferred to a later milestone.
- `package-lock.json`: reproducible npm dependency resolution for local and CI installs.
- `server/providers/`: the sample source, the API-Football and API-NBA clients and mappings, and the shared client
  with its request limit and cache.
- `server/aggregate.js`: turns match-by-match lines into per-opponent splits.
- `server/history.js`, `server/import-history.js`: validates and imports provenance-aware historical snapshots.
- `server/providers/hoopr.js`, `server/import-hoopr.js`: maps the public hoopR NBA player-game-log release into the
  historical importer.
- `server/providers/statsbomb.js`, `server/import-statsbomb.js`: maps StatsBomb Open Data matches, lineups, and events
  into football historical snapshots.
- `server/providers/fbref.js`, `server/import-fbref.js`: maps the pre-scraped worldfootballR FBref Big Five match
  tables into football historical snapshots.
- `server/sample/generate.js`: the generator for the fictional league.
- `server/db.js`, `server/dataset.js`: database schema and the payload the page reads.
- `test/`: the tests and their fixtures.

## Notes

- The server is for your own machine. It has no login, so do not expose it to a network.
- Sample teams and players are fictional. Any resemblance to real people is a coincidence.
- Check the terms of use for API-Sports and for any data you publish from live feeds.

### Slip pricing and NBA paper results

In Slip X-Ray, enter the decimal price offered for the exact set of picks. A multi without a quote
shows probability and fair odds only. A changed subset needs a new quote. A single pick uses its
own price. POST /api/slip-xray accepts optional numeric `quotedOdds` greater than 1. Unpriced slips
return null for combinedOdds, expectedValue, quarterKelly and recommendedStake.

Run `npm run paper:nba` for a read-only replay of stored NBA recommendations. Add `-- --details`
to include individual records. Set PSL_DB and PSL_BASKETBALL_SEASON in the shell to override
data/app.db and 2026/27. The report uses the first eligible recommendation per game, player and
market across runs. It checks the stored side, line, price and capture time against the forecast
snapshot and excludes stale prices and forecasts generated at or after scheduled tipoff.
Each win, loss or push counts as one simulated unit. Only wins and losses enter hit rate and
Brier score. Missing stats, pending outcomes and nonparticipants stay separate. ROI is a decimal
fraction. This replay depends on retained snapshots. It cannot establish real execution prices
or independence between picks in the same game.

### NBA research tools

Open Predictions and choose Load results under NBA paper performance. The read-only
`GET /api/edges/paper?season=2026/27` summary compares fixed strategies, confidence bands,
markets, games and dates. Each comparison uses the same first eligible picks. Only wins and losses
with non-integer lines and both prices qualify for paired Brier scores. The market benchmark
normalizes the two implied probabilities at forecast time. It is not a closing price.
Treat the group results as descriptive. Validate changes on later slates before promotion.

To preview one licensed historical event export from The Odds API, run
`npm run props:history -- snapshot.json bookmaker_key`. Supply the historical event-odds
envelope with timestamp, data, NBA teams, commencement time and bookmaker markets in decimal
format. Append `--apply` to write matched pairs to the existing database. The importer requires
a pregame snapshot, a unique game and a unique player name from game lines or stored predictions.
It keeps each book separate and skips incomplete price pairs. Repeating a snapshot does not
replace rows. Importing historical lines never changes previously saved forecast snapshots.
These commands use PSL_DB and PSL_BASKETBALL_SEASON from the shell.

Run `npm run benchmark:catboost -- --input data/exports/prediction-training-2026-27.jsonl --check-only`
to check chronological folds without installing dependencies. For actual fitting, install
`catboost` in the active Python environment and omit `--check-only`. The optional runner
compares residual predictions for minutes, points, assists and rebounds against matched baseline
rows, using only results recorded before each validation cutoff. It prints per-fold scores without
changing the production model. The default training workflow still uses ridge regression.

### NBA calibration, usage and coverage

The paper dashboard compares the current model version with research alternatives. The live
forecast stays unchanged. Each production comparison takes the earliest eligible pregame
prediction per player and game, requires positive actual and projected minutes and at least
three prior appearances. The minutes trial averages the saved estimate with recent median
minutes. The rate trial averages the saved projection with recent total production divided
by minutes played, scaled to the saved minutes. The usage comparison removes the saved
teammate-absence multiplier while holding minutes and the recorded bias adjustment fixed.
Each table uses matching observations across alternatives. Daily changes are descriptive.

For each eligible two-sided, non-integer pick, the probability trial uses standardized errors
from the same model version recorded by that forecast cutoff. It requires at least 50 prior
observations from five games for the stat. The estimated chance of going over is the fraction
of earlier errors above the standardized line, with one extra observation on each side for
smoothing. The other trial averages the saved and margin-adjusted market probabilities.
Neither comparison establishes performance on future slates.

Run `npm run audit:replay -- data/exports/prediction-replay-2026-27.jsonl` to repeat production
tests separately per model version and season. Run `npm run paper:nba -- --details` for
`audit.coverage.missing`, ordered with forecasted games first. Targets use the scheduler's
24-hour, 1-hour, 15-minute and closing windows. A game with prices outside these windows still
counts as priced. The live capture cycle reports missing two-sided player prices separately
from provider success. This diagnostic does not trigger additional provider requests.

### Forward test for player production per minute

The research branch stores a separate recent-rate-v1 forecast inside new pregame snapshots.
For points, rebounds, assists and made threes, average the saved estimate and the recent
total per minute multiplied by the same projected minutes. Require three prior appearances
with positive minutes and a recorded stat. The trial does not change recommendations.

To include forecasts already saved for upcoming fixtures, run `npm run forward:nba -- --freeze`
once. This selects the latest available pregame forecast per player and game, locks the
matched estimates under the database directory in exports, and never replaces that file.
Keep it with the database. Use the same PSL_DB and PSL_BASKETBALL_SEASON for future reports.
Run `npm run forward:nba` or refresh NBA paper performance after the normal score import
and settlement. Reports use the earliest registered pair per player and game, omit DNPs
and missing stats, and reflect corrected scores. Negative error changes favour the trial.
There is no automatic promotion.

The Stake file importer also accepts a single player board with fixture, scheduled,
capturedAt, sourceUrl and rows. It requires an exact unambiguous player match among
the game's predictions or box scores. Preview with `npm run import-stake -- --file board.json --dry-run`.

The forward report keeps the original registration separate from the rolling sample.
Use `original.metrics` for the fixed comparison and `original.fixtures` for game progress.
Check `original.unmatched` before interpreting results. It counts registrations that no
longer match a valid pregame prediction. A final game can still have pending player lines.
