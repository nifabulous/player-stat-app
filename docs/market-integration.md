# Stake-style market integration

Bookmaker markets should be treated as a timestamped comparison layer, not as the outcome the model is trained to predict.

## Provider-neutral input

Import a snapshot with one row per game, player/team, market, and line:

```json
{
  "provider": "stake",
  "capturedAt": "2026-11-27T16:50:00.000Z",
  "gameId": "canonical-game-id",
  "playerId": "canonical-player-id",
  "market": "pointsReboundsAssists",
  "line": 29.5,
  "overOdds": 1.92,
  "underOdds": 1.76,
  "sourceUrl": "https://…"
}
```

The importer should resolve the canonical game/player/team first, reject unknown identities, retain the capture time, and never overwrite a prior snapshot. Direct scraping should only be used when explicitly authorised and permitted by the provider; an exported/API feed is safer and auditable.

## How it enters predictions

At prediction cutoff, join the latest market snapshot for the same game and market. Remove the overround from the two-way prices, then calculate:

- model probability and bookmaker implied probability;
- expected value after a configurable margin of safety;
- model line minus market line (the “edge”);
- disagreement and stale-line flags.

Store those values in the forecast feature snapshot. Do not feed post-tipoff odds into a pre-game forecast.
Lines captured after the cutoff or more than 36 hours before it are marked stale by default. The feature snapshot also
contains `marketCoverage`: `unavailable` means no usable line was imported, `stale` means only old lines were found, and
`available` means at least one fresh line exists. A fresh snapshot with no recommendation is therefore distinct from a
missing market feed.

## How it enters ML

Use the market as a baseline and feature, not a label. Train on settled player/team actuals with strict time splits. Track calibration, mean absolute error, and closing-line value separately. A market feature is eligible only when its capture timestamp is before the forecast cutoff; missing markets stay null and are not converted to zero.

The implementation uses the `market_lines` table plus the `import-stake --file <capture.json>` command. Stake's live
read-only adapter and saved captures share the same provider-neutral normalizer, so browser/API exports can include
moneylines, spreads, totals, team totals, and player props without coupling the prediction engine to Stake's page layout.

For multi-leg research, `POST /api/ticket-plan` with `{"legs":[...]}` applies a minimum 55% model probability, 3 percentage-point
edge, non-negative expected value, fresh pricing, and one-leg-per-player default. It returns singles first, distinct-game
two- and three-leg combinations, same-game groups, rejected-leg reasons, and a flat-stake research risk summary. It does
not place bets. A leg must also pass the [market check](pick-market-check.md), so the plan is empty until a market is
proven.

`POST /api/ticket-export` accepts the eligible legs plus provider metadata and returns a read-only SportyBet checklist.
Each eligible row carries the provider event ID, a direct event URL, fixture, exact market and selection labels, line,
odds, and capture time. The exporter removes Manchester United fixtures case-insensitively and rejects missing event IDs,
missing market labels, stale or suspended prices, unsupported providers, duplicate IDs, and invalid odds. Rejected rows
retain machine-readable reasons so the UI never silently drops a leg. The response is marked `researchOnly: true`; it does
not log in, place a wager, or submit a stake. The browser operator must verify the current line before using SportyBet's
**Book Bet** action.

Football quote evaluation is exposed separately at
`GET /api/football/market-evaluation`. It settles BTTS, result, total-goals,
team-goals, corners, and cards families from pre-kickoff quotes. Corners and
cards require canonical team-stat evidence; missing evidence is skipped. The
response includes quoted/settled counts, hit rate, flat-stake profit/ROI, and
opening-to-close price movement so market-family thresholds can be calibrated
without mixing CLV with outcome accuracy.

`GET /api/football/predictions/evaluation` also returns probability reliability
buckets and `thresholdReadiness`. The model does not auto-change thresholds
until a family reaches the settled-sample gate, so calibration remains
point-in-time and reviewable.

`GET /api/football/canary` is the read-only preflight for live operations. It
reports due T−24, T−1, T−15, and closing windows, settled market evidence,
calibration readiness, and whether recommendations are allowed. Pair it with
`npm run football-market-capture-cycle -- --dry-run` before a live refresh.

## Pregame timing and closing-line review

Run `npm run pregame-cycle -- --season 2026/27` from a five-minute scheduler. The default selector is games scheduled
60 minutes from the cycle timestamp with a ±10-minute window. The capture cycle also runs a 15-minute decision refresh
with a ±5-minute window, plus the existing T−24-hour and T−5-minute checkpoints. T−1 and T−15 refresh Stake, optional
Odds API moneylines, ESPN availability, and only the selected games' predictions; T−24 and T−5 are capture-only.
`--lead-time-minutes` changes the lead rule; it does not
change the forecast cutoff, which remains the actual cycle timestamp.

Every imported line remains an immutable `market_lines` row. Use
`GET /api/markets/history?gameId=<id>&playerId=<id>&market=points` to compare opening, latest, and pre-tip closing
lines and prices. For an over, a higher closing line is favorable, because the entry needs fewer points than
the market asks for at the close. For an under, a lower closing line is favorable.
Price movement is reported separately so a line move and an odds move cannot be conflated. It follows the opening line,
and is `null` if the closing capture no longer offers that line.

One capture holds many alternate lines. `opening`, `latest`, `closing`, and each entry in `windows` show the main line of
their capture, which is the line priced closest to even. One-sided ladder prices are skipped, because they carry a
larger margin than the over and under prices of the same line. Add `provider` to follow one bookmaker, because two
snapshots can otherwise come from different bookmakers. To compare a pick, add `side`, `line`, and `odds`. The
response then includes `closingForLine`, which is the pick's own line if the closing capture still offers it and the main
line if it does not. `closingLineValue` compares the pick with that row. Before tip-off, `closing` is the latest price so
far, `closingForLine` is `null`, and `closingLineValue` is unavailable.

`GET /api/predictions/ledger` applies the same rule to each recorded selection. The closing-line value is unavailable in
these cases, and the summary leaves the selection out:

- The game hasn't started. Until tip-off, a later capture can replace the latest price.
- No price for both sides was captured after the entry quote and before tip-off. The entry quote is not a closing price.
  A price imported after tip-off doesn't count, whatever its capture time says.
- The closing row has no price for the picked side, even if its line differs from the pick.

`totals` and `clv` cover every selection that matches the request, even when `limit` returns fewer rows. The `scope` of
`clv` is `full-filtered-ledger`, and `available` counts the selections that have a closing-line value. The rows are
sorted by tip-off, latest first. Each row names its `player` and its `game` (`away at home`), or `null` if there is no
such record.

Settled evaluation exposes flat-stake `profit`, `turnover`, `roi`, and `yield` by market side. These are descriptive
research metrics, not staking advice. The ticket planner in the Predictions view uses only fresh positive-EV legs and
returns research output; it never submits a bet.
