# Product and Engineering Roadmap

Phases 2 to 5 are on hold. The current NBA forecast is less accurate than the bookmaker's price, so work on lines,
consensus, strategies, and parlays waits until a forecast beats that price on games it has not seen.

This document tracks the next planned improvements for Player Stat Lab after the Phase 1 ticket-planning and robustness integrity fixes (PRs #200 through #206).

## Completed Foundations

| PR | Area | Status |
|---|---|---|
| #193 to #198 | Basketball count-stat specialists, game/team specialist, verified player positions, position-aware minutes reconciliation | Merged |
| #199 | Shared Prediction Robustness Engine (`server/prediction-robustness.js`) | Merged |
| #200 to #201 | EV recalculation, SportyBet market ID filtering, contiguous specialist probability ladders | Merged |
| #203 to #204 | Alternate Line Intelligence Engine (`server/alternate-lines.js`) and API route | Merged |
| #205 | Quote freshness, suspension, future/post-kickoff validation, provider and product isolation, shared push-aware EV | Merged |
| #206 | Server-side robustness resolver (`server/robustness-resolver.js`) with strict cutoff provenance | Merged |
| #208 to #209 | SportyBet NBA player props & alternate milestone ladders, extended 3PM ladder (`p1Plus` to `p10Plus`) | Merged |
| #210 to #214 | Shared market-anchored pick gate, settled evidence report (`npm run picks:evidence`), SportyBet team-total and duplicate-fixture fixes, read-cache performance pass, `stake-nba-capture` skill | Merged |

## Phase 2: Automated Alternate-Line Intelligence

- **Capture available bookmaker ladders automatically.** Save primary and alternate lines independently with exact capture timestamps, provider, product, and suspension status.
- **Evaluate every genuinely offered line.** Run the Alternate Line Intelligence Engine automatically against incoming player-prop captures without relying on manual API calls.
- **Calculate exact incremental line worth.** Show the exact probability gained at each step (for example, `P(exact = 6)` when moving from Under 5.5 to Under 6.5) alongside the break-even shift and payout reduction.
- **Store immutable evaluations and rejection reasons.** Record why each line passed, received `CONSIDER`, or received `PASS`/`RECHECK`.
- **Surface comparisons in the specialist workspace.** Show the full line ladder (default and alternate lines side by side with odds, model probability, consensus probability, break-even probability, cushion, incremental coverage, and stress-test survival) in the UI.
- **Track line movement and closing prices.** Record subsequent snapshots for alternate lines to measure closing-line value (CLV).

## Phase 3: Multi-Bookmaker Consensus and Opportunity Modelling

- **Build an independent multi-bookmaker consensus engine.** Remove margin per bookmaker independently, compute the median fair probability across reference sources (excluding the bookmaker being evaluated), measure cross-book disagreement, and test the three-reference-bookmaker threshold in shadow mode.
- **Separate underlying opportunities from conversion rates across specialists:**
  - **Assists:** potential assists per minute, passes made, touches, time of possession, teammate shooting conversion.
  - **Rebounds:** rebound chances per minute, contested vs uncontested rebounds, offensive vs defensive chances, opponent missed-shot projections, teammate competition.
  - **Points / 3PM:** shot attempts, shot locations, free-throw attempts, catch-and-shoot opportunities, shot openness.
  - **Steals / Blocks / Fouls / Turnovers:** deflections, opponent passing volume, rim attempts contested, drives defended, defensive pressure.
- **Connect injury news to bookmaker reaction time.** Record when injury news is first observed, affected teammates, prior vs revised projections, and when each bookmaker moves, suspends, or reopens its lines.
- **Separate data and settlement sources.** Keep player tracking (forecasting opportunities), live box scores (provisional), final official box scores (statistical evaluation), corrected official box scores (revised evaluation), and bookmaker settlement (actual ticket P&L) distinct.

## Phase 4: Historical Strategy Comparison

Evaluate the following strategies against identical historical fixtures using only genuinely observed pregame prices:

| Strategy | Research question |
|---|---|
| Default bookmaker lines | How does the baseline approach perform? |
| One-step alternate lines | Does moving one threshold improve results after adjusting for shorter odds? |
| Two-step alternate lines | Does higher hit rate offset the reduced payout? |
| Robustness-ranked lines | Does the Prediction Robustness Engine improve outcomes and reduce blowups? |
| Highest model probability | Does prioritizing hit rate improve profitability? |
| Highest expected value | Does prioritizing theoretical edge outperform alternatives? |

## Phase 5: Parlay and SGM Evaluation

- Capture actual combined bookmaker prices for SGMs and multi-game parlays instead of relying on multiplied single-leg odds.
- Simulate correlated outcomes using empirical box-score correlations.
- Track individual leg failure rates, performance by ticket length, calibration, drawdown, and simulated ROI.
- Keep zero-selection days allowed whenever no ticket clears all checks.

## Related Documentation

- [docs/architecture.md](architecture.md): module ownership and file-size guardrails.
- [docs/three-pm-specialist.md](three-pm-specialist.md): Over 3PM Specialist architecture and evaluation.
- [docs/workstreams/basketball-progress.md](workstreams/basketball-progress.md): basketball expansion deliverable tracker.
