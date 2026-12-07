# Phase 2 football market evaluation design

**Date:** 2026-12-06
**Status:** Approved scope

## Goal

Make the stored SportyBet/Stake football market capture useful for learning by
settling BTTS, totals, team goals, corners, and cards, while reporting opening-
to-close price movement separately from hit rate.

## Design

Add a pure, read-only evaluator over `football_market_quotes`,
`football_matches`, and `football_match_team_stats`. It selects the latest
pre-kickoff quote for each match/market/line/selection identity, settles only
finished matches with the required stat evidence, and returns family-level
counts, hit rates, flat-stake profit/ROI, skipped rows, and CLV-style price
movement.

Supported families:

- `result` (home/draw/away)
- `btts`
- `total_goals`
- `home_goals_total`, `away_goals_total`
- `corners_total`, `home_corners_total`, `away_corners_total`
- `cards_total`, `home_cards_total`, `away_cards_total`

Cards are yellow plus red cards. Corners and cards require team-stat evidence;
rows without it remain skipped rather than being treated as zero. For each
selection, a winning quote earns odds minus one and a losing quote loses one.
CLV is reported as opening odds minus closing odds for the same selection; it
is descriptive and not a staking instruction.

Expose the evaluator through `GET /api/football/market-evaluation` with
competition, season, from, to, and market-family filters. The endpoint is
read-only and does not alter prediction or odds tables.
