# UI-05 Player intelligence drawer

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Clicking a basketball player opens a right-hand panel on the current page with the projection, availability, recent form, opponent, teammate effects, bookmaker prices and past forecast accuracy.

**Architecture:** A pure model (`public/app/player-drawer-model.js`) owns form windows, forecast joining, accuracy, opponent wording and market summaries. A view module (`public/app/player-drawer.js`) loads data per section and renders the panel. Both load on first open through `PSLModuleLoader`. Existing endpoints only; no server change beyond static allowlists.

## Global constraints

- The full player profile stays reachable (button in the panel, and `view=player` links).
- Football players keep the current behaviour (open the profile page).
- Never show a bet, edge or recommendation. Follow `docs/pick-market-check.md`: bookmaker prices are information only, with no implied-probability comparison against the model.
- Forecast history comes from the `rolling-form` model, not the 3PM specialist. Label it.
- Only forecasts generated before tip-off count in accuracy and charts.
- 650-line budget per file. No em or en dashes, no middle dots, `n/a` for missing values.
- Chart hues validated: actual `#2F7FC1`, forecast `#D97757` (light and dark, all six checks).

## Data sources

| Section | Source |
|---|---|
| Header, projection, ladder, reasons, teammate effects, opponent factor | `/api/agents/three-pm` (latest run) |
| Availability and report | 3PM `injuryReport`, else `/api/injuries` |
| Recent form and trends | `/api/players/:id/games` |
| Forecast vs actual | `/api/predictions/history?playerId=` |
| Bookmaker prices | `/api/markets/history?gameId=&playerId=&market=threes` |

Not available: per-player accuracy for the 3PM specialist (no endpoint). The panel says so and shows the rolling-form accuracy.

## Tasks

- [ ] **Task 1: Model and tests.** Form window, averages, forecast join (latest pre-tipoff forecast per game), accuracy, opponent wording, market summary (main two-way line and alternate ladder per provider).
- [ ] **Task 2: Panel.** `drawer=<playerId>` URL key, open and close, focus, Escape, Back; sections with their own loading and error states; SVG charts with tooltips and a table view.
- [ ] **Task 3: Triggers.** Player names (`data-open`) open the panel for live basketball; specialist workspace names open it too, row details keep a separate button.
- [ ] **Task 4: Verify and ship.** Tests, architecture check, browser pass (desktop and 375px, both themes), Loopkeeper, PR, merge when green.
