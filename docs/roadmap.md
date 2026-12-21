# Product and Engineering Roadmap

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

## Phase 2: Automated Alternate-Line Intelligence

- **Capture available bookmaker ladders automatically.** Save primary and alternate lines independently with exact capture timestamps, provider, product, and suspension status.
- **Evaluate every genuinely offered line.** Run the Alternate Line Intelligence Engine automatically against incoming player-prop captures without relying on manual API calls.
- **Store immutable evaluations and rejection reasons.** Record why each line passed, received `CONSIDER`, or received `PASS`/`RECHECK`.
- **Surface comparisons in the specialist workspace.** Show the full line ladder (default and alternate lines side by side with odds, model probability, break-even probability, cushion, and stress-test survival) in the UI.
- **Track line movement and closing prices.** Record subsequent snapshots for alternate lines to measure closing-line value (CLV).

## Phase 3: Historical Strategy Comparison

Evaluate the following strategies against identical historical fixtures using only genuinely observed pregame prices:

| Strategy | Research question |
|---|---|
| Default bookmaker lines | How does the baseline approach perform? |
| One-step alternate lines | Does moving one threshold improve results after adjusting for shorter odds? |
| Two-step alternate lines | Does higher hit rate offset the reduced payout? |
| Robustness-ranked lines | Does the Prediction Robustness Engine improve outcomes and reduce blowups? |
| Highest model probability | Does prioritizing hit rate improve profitability? |
| Highest expected value | Does prioritizing theoretical edge outperform alternatives? |

## Phase 4: Parlay and SGM Evaluation

- Capture actual combined bookmaker prices for SGMs and multi-game parlays instead of relying on multiplied single-leg odds.
- Simulate correlated outcomes using empirical box-score correlations.
- Track individual leg failure rates, performance by ticket length, calibration, drawdown, and simulated ROI.
- Keep zero-selection days allowed whenever no ticket clears all checks.

## Related Documentation

- [docs/architecture.md](architecture.md): module ownership and file-size guardrails.
- [docs/three-pm-specialist.md](three-pm-specialist.md): Over 3PM Specialist architecture and evaluation.
- [docs/workstreams/basketball-progress.md](workstreams/basketball-progress.md): basketball expansion deliverable tracker.
