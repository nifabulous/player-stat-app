# UI-06 performance dashboard implementation plan

**Goal:** One Performance overview that shows how recorded NBA model candidates did, with filters and a drill-down to the frozen selections.

**Architecture:** A read-only endpoint, `GET /api/performance/report`, aggregates the pregame selections that `server/nba-paper-report.js` already builds. The page renders the result and computes no statistics of its own. No schema, model, agent or pick-gate changes.

## Invariant

Every number on the page comes from selections that were frozen before tip-off (forecast generated before the game, price captured at or before the forecast cutoff, first selection per game, player and market). Same game and unlabelled prices never mix with standalone prices. Nothing is presented as a bet.

## Scope

| Spec item | Decision |
| --- | --- |
| Cumulative simulated profit, drawdown | Shown, by Lagos game day, one unit per selection |
| Calibration curve, probability bands | Shown, 10 point bands, model against bookmaker |
| Model against bookmaker | Brier score and log loss on the same settled selections |
| Market heatmap | Market by side, return and count in every cell |
| Expected against actual | Table per market: average miss and bias |
| Closing-line movement | Counts only selections with a later pregame price. Live data has none today, so the panel says so |
| Validation status | Statuses from `server/pick-evidence.js`, with settled picks and game days |
| Filters | Date range, market, over or under, bookmaker, model version, price type |
| Sport, competition | NBA only. Football has no graded priced selections |
| Specialist filter | Not a property of these selections. The page links to each specialist's own record |
| All forecasts | Only recorded candidates carry a price, so the filter is left out and the page says what it covers |

## Part 1: data (first pull request)

**Files**

- Create `server/performance-report.js`
  - `loadPerformance(db, season)` returns `{entries, evidence}`. Entries are the paper report entries plus `modelVersion`, `player` and `game`.
  - `buildReport(data, filters)` is pure and returns the response body.
- Create `server/performance-route.js`
  - `handlePerformanceRequest({db, url, send, memoByDbVersion})` returns `true` when it handled the request.
- Modify `server/nba-paper-report.js`: add `expected` and `actual` to each entry.
- Modify `server/pick-evidence.js`: export `clusteredMean`.
- Modify `server/index.js`: dispatch the route within the 650 line budget.
- Modify `server/background-reports.js`: rebuild the default report on the worker.
- Test `test/performance-report.test.js`.

**Request**

`season`, `from`, `to` (Lagos dates), `market`, `side` (`over`, `under`), `provider`, `model`, `price` (`not-standalone` default, `sgm`, `unspecified`, `standalone`), and drill-down keys `day` and `band` (lower bound, such as `0.6`). Drill-down keys narrow only the selection list.

**Response**

`season`, `coverage`, `options`, `applied`, `summary`, `byDay`, `bands`, `scores`, `markets`, `projection`, `closing`, `evidence`, `selections` (`total` and at most 100 rows, newest first).

**Definitions**

- Units are wins, losses and pushes. A win returns `odds - 1`, a loss `-1`, a push `0`. Void, pending and missing results are excluded.
- `roiError` is one standard error of the return, clustered by game, because picks from one game move together.
- Drawdown is the fall from the highest cumulative profit so far, starting at zero.

**Tests**

Price type separation, Lagos day grouping across midnight, void and pending excluded from units, cumulative profit and drawdown, band edges (0.6 falls in the 60 band), bookmaker scores on the same rows, closing movement only for a later capture before tip-off, drill-down leaving summaries unchanged, and rejected parameters.

## Part 2: page (second pull request)

- Create `public/app/performance.js`, `public/app/performance-charts.js`, `public/styles/performance.css`.
- Add the `performance` view and its URL keys to `public/view-state.js`, an Overview section to `public/shell-nav.js`, the module to `public/app/module-loader.js`, and the assets to the server allowlists.
- Every chart has a table form and opens its selections. Player names open the player drawer.
- Check 375, 768, 1024, 1280 and 1440 pixels in both themes.
