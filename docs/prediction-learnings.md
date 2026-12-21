# Prediction Context and Learnings

Last updated: 2026-11-30

## Project context

Player Stat Lab covers NBA and football predictions. The prediction workflow is
expected to include the complete fixture list shown by the match centre, grouped
by league, with team markets, player props, combination markets, and same-game
multis where the underlying data is available.

Stake-style markets are useful as a market vocabulary, not as proof that a
selection is good. Market lines, odds, and last-five values should be imported
with their timestamp and mapped to normalized market IDs before they influence
the model or an edge calculation.

## Football audit: 29 November 2026

Settled-only results from the full prediction slate:

| Market | Correct | Settled | Accuracy |
|---|---:|---:|---:|
| Over 2.5 goals | 10 | 14 | 71% |
| BTTS/GG | 10 | 14 | 71% |
| Team to score 2+ | 8 | 13 | 62% |
| Match winners | 6 | 14 | 43% |
| Over corners | 6 | 14 | 43% |

Across those five Top-20 lists, the combined settled result was 40/69 (58%).
The lists overlap heavily, so this is not 69 independent bets.

Other audited picks:

- Mixed A: 8/14 settled legs.
- Mixed B: 9/16 settled legs.
- Player props: 8/10 correct.
- The five explicitly suggested same-game multis all won: three Arsenal–Man
  City combinations and two Fulham–Bournemouth combinations.
- SportyBet's ₦8,000 loss came from five placed multis; it must not be used as
  the hit rate for the full prediction slate.

## What worked

- Goal-based markets (Over 2.5 and BTTS) outperformed straight match winners
  in the single 14-match audit above.
- Player props were strong when the player was confirmed active and the line
  was supported by actual shots, role, and recent usage.
- Same-game combinations worked when they were built around coherent match
  scripts rather than unrelated long-shot legs.

## What failed or needs tightening

- Straight match-winner picks were hurt by draws and should not be treated as
  the default market.
- Corners were weaker than expected; corner overs need team-specific corner
  rates, opponent allowance, pace, wing usage, and referee/game-state inputs.
- A live, scheduled, unavailable, or postponed fixture must never be counted as
  a settled win or loss. Keep `pending`, `live`, `settled`, and `void` states.
- A long accumulator can lose on one leg even when many individual predictions
  are correct. Always report leg-level hit rates separately from ticket P/L.
- Injury and availability checks must be current. Previous NBA reviews exposed
  the cost of stale assumptions (for example, Embiid availability and Banchero's
  absence).

## Required workflow for future prediction reviews

1. Import and count every fixture from the match centre before selecting picks.
2. Verify start time, competition, status, injuries, suspensions, and expected
   lineups; record the source timestamp.
3. Import available market lines and odds across match, team, player, half,
   quarter, combo, and same-game markets. Do not invent unavailable lines.
4. Generate probabilities, fair odds, edge, confidence, and a short rationale;
   show the market line used for every recommendation.
5. Separate safer singles, short-term stake candidates, and high-variance
   multis. Require explicit user approval before placing anything.
6. After full time, settle every leg from a results source, preserving the
   original prediction, odds, line, and source timestamp.
7. Report by market, league, and fixture status. Include hit rate, calibration,
   closing-line movement where available, and ticket P/L as separate metrics.

## Model improvements to carry forward

- Use rolling player and team game logs, opponent-specific splits, home/away,
  rest, pace, injuries, projected minutes, and starting-lineup confirmation.
- Add market-aware features for totals, handicaps, team totals, shots, shots on
  target, corners, fouls, cards, and player combinations.
- Train and evaluate separate models by market family instead of one generic
  score.
- Calibrate probabilities and only surface a pick when model probability clears
  the implied probability by a documented margin after vig adjustment.
- Track performance by market and confidence bucket, not just overall accuracy.
- Keep an audit trail so every prediction can be replayed against the exact data
  and odds available at prediction time.

## Implemented in the first improvement slice

- Evaluation now reports market-level over/under wins, losses, pushes, hit rate,
  average edge, expected value, stale lines, did-not-play outcomes, and pending
  predictions without treating non-played rows as losses.
- Forecasts now retain the full market snapshot and expose deterministic
  `recommendedMarkets` only when the line is fresh and clears configured
  probability, edge, and expected-value floors.
- The daily NBA slate now keeps every Match Center fixture and reports fixture
  coverage, games with forecasts, games without forecasts, and the reason a
  fixture has no player forecast.
- The browser now labels market rows as recommended or context-only and shows
  fixture coverage directly in the daily research slate.
- The rolling-form model keeps raw availability status for auditability while
  decaying the model's effective availability over a 36-hour freshness window;
  stale out reports do not zero a player's forecast automatically.
- Team score forecasts now use a league-anchor-v2 calibration: recent team
  scoring and opponent points allowed are blended with the current league
  scoring baseline, with a home-court adjustment and wider uncertainty bounds.
- Availability adjustments now decay with evidence age and scale by recent
  minutes and starter rate, so stale or low-role reports have less influence.
- Same-game multi recommendations now have an API quality gate: at least two
  legs, no more than four, each leg at least 55% probability, and joint
  probability at least 25%; edge floors apply when edge data is supplied.
- Evaluation now aggregates market performance into player-stat, player-count,
  and player-combo families so threshold changes can be evidence-led.

The next model phase should use the accumulated market-performance report to
calibrate thresholds by market family, then add challenger models only after
enough settled observations exist.

