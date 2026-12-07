# Phase 1 prediction safety design

**Date:** 2026-12-06
**Status:** Approved scope

## Goal

Prevent avoidable recommendations before adding new market families. Phase 1
will ensure player props require a fresh market, block zero/DNP-heavy recent
logs, make football result recommendations mutually exclusive, and add a
distinct T-15 capture and refresh checkpoint.

## Scope

### NBA player recommendations

- The existing forecast remains available for analysis.
- `recommendedMarkets` is empty unless the player has a usable fresh market
  snapshot with a valid line and price.
- A player with at least two explicit non-played/zero-minute rows in the most
  recent five participation records is blocked with reason
  `zero-heavy-recent-log`.
- Existing explicit-out and low-play-probability guards remain unchanged.
- The snapshot records `participationQuality` and the guard reason so the UI
  distinguishes no market from unsafe participation evidence.

### Football result recommendations

- Keep all probability/price comparisons for audit.
- Mark at most one 1X2 side as `recommended` per match, selected by highest
  positive edge, then probability, then stable selection order.
- Mark at most one total-2.5 side as `recommended` per match using the same
  ordering.
- Non-selected mutually exclusive sides retain `suppressedReason`.

### Capture timing

- Add `t15` at 15 minutes before tipoff with a five-minute tolerance.
- T-15 is a decision refresh: it captures markets, refreshes availability,
  and regenerates predictions for selected games.
- Existing T-24, T-1, and closing behavior remains compatible.

## Non-goals

- No new football market families in this phase.
- No automatic model promotion or staking logic.
- No deletion or rewriting of immutable odds or prediction history.

## Verification

Focused tests cover market gating, zero-heavy participation, exclusive
football recommendations, capture-window classification, and T-15 refresh
behavior. The full existing test suite must remain green.
