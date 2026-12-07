# Prediction Streaks Design

**Date:** 2026-12-02  
**Status:** Approved design; implementation pending

## Goal

Add a dedicated **Predictions → Streaks** section that turns recent player and team game logs into an explainable streak board, while keeping the current model forecasts unchanged in version one.

The section should resemble the supplied cheatsheet references: compact rows with a team mark, a metric threshold, a hit count such as `8/8`, and a date context. It should use the existing Player Stat Lab visual language, canonical identities, prediction data, and imported Stake markets.

## Product decisions

- Location: a new **Streaks** tab inside Predictions.
- Scope: a **Players / Teams** toggle.
- Primary display: canonical, stable streak thresholds.
- Market enrichment: a separate comparison against the current Stake line when available.
- Prediction behavior: version one is an evidence/ranking layer; it does not modify raw model projections.
- Model experimentation: any later streak feature enters through a challenger/backtest workflow first.

## Streak definitions

### Canonical thresholds

The main board uses stable metric thresholds so rows remain comparable across dates. Initial thresholds should cover the existing basketball metrics:

- Points: 10+
- Rebounds: 5+
- Assists: 4+
- Three-pointers made: 2+
- Turnovers: 2+
- Blocks: 1+
- Points + rebounds: 15+
- Points + assists + rebounds (PRA): 20+
- Assists + rebounds: 8+
- Steals + blocks: 1.5
- First-quarter points: 4+
- Personal fouls: 2

Thresholds must be configuration-driven so they can be reviewed without changing the UI contract.

### Eligibility and window

- Use only completed games before the selected slate date/cutoff.
- Include only canonical rows marked `played = 1` with `minutes > 0` in the eligible denominator. A zero-stat game with positive minutes is a genuine result, not a DNP.
- Use a rolling 20 eligible-game window, or all available eligible games when fewer than 20 exist.
- Require at least five eligible games before a streak appears in the qualified board.
- A **100% streak** is a row where every eligible game in the selected window clears the canonical threshold.
- Preserve hits and eligible games separately; never display an unqualified percentage without the sample count.

Mode definitions:

- **100% only:** rate equals 100% and eligible games meet the five-game minimum.
- **Strong streaks:** rate is at least 80% and eligible games meet the five-game minimum.
- **All qualified:** every row meeting the five-game minimum, sorted by rate, sample size, and recency.

### Stake-line comparison

Stake data is an enrichment, not a replacement for the canonical streak:

- Join the current line by canonical player/team/game identity and metric.
- Show the line, over/under odds, capture time, and the player's historical rate of clearing that exact line when enough observations exist.
- Calculate an exact-line historical rate only when at least five point-in-time market snapshots exist for that player/metric. Otherwise show `insufficient line history`.
- Mark lines as unavailable or stale rather than silently dropping the comparison.
- Never use today's Stake line to retroactively redefine a historical canonical streak.

## User experience

The Predictions segmented navigation gains a fifth section: **Streaks**. The section includes:

- The shared slate-date selector used by Today.
- A Players / Teams scope toggle.
- Metric filters for PTS, AST, REB, 3PM, PRA, P+R, A+R, TO, BLK, Q1 Points, and PF.
- A mode filter: **100% only**, **Strong streaks**, or **All qualified**.
- Summary tiles for perfect streaks, qualified rows, market-aligned rows, and caution flags.
- Compact responsive rows/cards containing the team logo or player image, name, threshold, hits/eligible games, current model estimate, Stake line/odds, line-clear rate, and availability/sample-quality flags.
- Row navigation into the existing player profile, team profile, or match context. No streak-row interaction places a wager.

On mobile, rows become stacked cards rather than requiring horizontal table scrolling. The section reuses existing team logos, player images, confidence chips, surfaces, and responsive table/card styles.

When Stake props are not imported, canonical streaks still render and the market area explicitly says that the Stake line is unavailable.

Team scope uses only metrics backed by reliable team-level game aggregates. Unsupported team metrics remain visible in the filter only when a future provider supplies the required aggregate, and otherwise return an explicit no-data state rather than a player-derived approximation.

## Data flow and architecture

Use a server-derived streak read model with short-lived caching:

`canonical game logs → point-in-time streak query → model forecast join → Stake market join → confidence/risk flags → Streaks tab`

This approach is preferred over browser-only computation because it centralizes definitions and identity matching, and over a permanent daily snapshot because it can reflect late results and late market imports without requiring a full rebuild.

The existing prediction ledger and raw forecast generation remain unchanged. Add a focused query/service layer and a dedicated API endpoint, for example:

`GET /api/predictions/streaks?sport=basketball&season=2026/27&date=YYYY-MM-DD&scope=player&metric=points&mode=perfect`

The endpoint response should include:

- `asOf` and selected date/cutoff
- Scope, metric, canonical threshold, hits, eligible games, rate, and last qualifying game
- Model estimate and confidence where a forecast exists
- Stake line, odds, capture time, and exact-line hit rate where available
- Availability, freshness, sample-quality, and caution flags

Cache keys must include sport, season, date/cutoff, scope, metric, mode, and relevant market freshness so a late import invalidates the affected result.

## Prediction impact

Version one uses streaks to rank and explain candidate plays. It does not change `recommendedMarkets`, the recommendation gate, the forecast mean, or the confidence score. Streak evidence is exposed separately so the UI can show agreement or disagreement with the model and market.

This prevents double-counting recent form already present in rolling features and avoids treating easy low thresholds as predictive proof. A later challenger experiment may add streak rates or threshold-relative features, but only after point-in-time replay/backtesting compares them with the current model.

Same-game multi research can use qualified streaks to shortlist legs, while the existing correlation and availability safeguards remain authoritative.

## Safeguards and edge cases

- Apply the slate cutoff centrally to prevent future-data leakage.
- Use canonical player/team IDs and existing aliases for market joins.
- Exclude postponed/cancelled games and rows without `played = 1` and `minutes > 0` from the eligible denominator.
- Surface contradictory or incomplete data with a caution badge.
- Treat zero-stat games with positive minutes as genuine results, not DNPs.
- Do not mark a row as qualified below the five-game minimum.
- Keep market freshness visible; stale lines are context, not a play signal.
- Keep unsupported team metrics in an explicit no-data state rather than deriving them from player rows.

## Testing and validation

Unit tests should cover threshold calculations, rolling-window boundaries, DNP/minutes handling, missing stats, postponed games, point-in-time cutoffs, mode thresholds, and the five-snapshot exact-line-history minimum. API tests should cover scope/metric/mode filters, identity matching, Stake-line joins, stale/unavailable markets, insufficient line history, caching, unsupported team metrics, and empty states.

UI checks should cover desktop and mobile layouts, keyboard navigation, accessible labels, profile/match links, and the no-Stake-data state. A replay/backtest check must prove that adding the display/read layer does not alter existing raw forecasts or settled ledger rows.

## Implementation boundary

The first implementation should add only the streak read model/API, the Predictions navigation/tab, the responsive streak board, and tests. Model training changes, automated betting, and sportsbook side effects are explicitly out of scope for version one.
