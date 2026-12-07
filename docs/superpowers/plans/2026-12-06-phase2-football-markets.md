# Phase 2 Football Market Evaluation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Score captured football market families and report hit rate, ROI, skipped evidence, and closing-price movement.

**Architecture:** Add a pure evaluator module over immutable football quotes and canonical settled match/team-stat rows. Register a narrow read-only route and test it with an in-memory fixture.

## Global Constraints

- Never convert missing corners/cards evidence into zero.
- Only quotes captured at or before kickoff are eligible.
- Preserve every quote row; evaluation is a read model.
- CLV is descriptive only and must not place or recommend a wager.

---

### Task 1: Implement and test the evaluator

**Files:**
- Create: `server/football-market-evaluation.js`
- Test: `test/football-market-evaluation.test.js`

- [x] Write failing tests for BTTS, result, total goals, team goals, corners, cards, skipped missing stats, and opening/close movement.
- [x] Run the focused test and verify the module is missing.
- [x] Implement deterministic quote selection, actual-outcome resolution, family aggregation, flat-stake profit/ROI, and CLV movement.
- [x] Run the focused test until green.

### Task 2: Add the read-only API route

**Files:**
- Modify: `server/football-route.js`
- Test: `test/football-predictions-api.test.js`

- [x] Write a failing API test for `/api/football/market-evaluation` and invalid filters.
- [x] Register the route with validated competition, season, date, and family parameters.
- [x] Run focused API tests.

### Task 3: Document and verify

**Files:**
- Modify: `README.md`
- Modify: `docs/market-integration.md`

- [x] Document the evaluator and the missing-stat/CLV semantics.
- [x] Run focused tests and architecture checks.
