# Match Center and Prediction Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make the basketball Match Center, lineup, prediction, data-trust, and accessibility experience feel complete for betting research without creating a god file.

**Architecture:** Keep canonical data and scoring logic on the server, expose small read-only projections for context and evaluation, and keep presentation in focused browser modules. Extend the existing basketball lineup renderer rather than replacing the Match Center route. Use app-owned SVG/CSS and existing Motion hooks; no new provider or persistence table is needed for presentation-only features.

**Tech Stack:** Node.js, SQLite, vanilla browser modules, HTML/CSS/SVG, Node test runner, existing Motion adapter.

## Global Constraints

- Preserve canonical 2026/27 data and distinguish roster position from tactical slot.
- Keep DNP, played-zero, missing-stat, and unavailable states separate.
- No default browser controls for new UI; use existing app-owned components.
- Keep new source modules within the architecture budgets.
- Run focused tests after each slice and the full suite before completion.

### Task 1: Lineup interaction and data-trust context — complete

**Files:**
- Modify: `public/app/basketball-lineup.js`
- Modify: `public/app/match.js`
- Modify: `public/styles/components.css`
- Test: `test/basketball-lineup.test.js`, `test/api.test.js`

Added court-marker ↔ roster-row linking, explicit source/freshness copy, starter/bench/DNP status badges, a compact-court
toggle, and a formation legend. The inspector and tactical assignment behavior remain intact.

### Task 2: Match Center context and upcoming-game presentation — complete

**Files:**
- Modify: `server/routes.js` or the existing Match Center route module
- Modify: `public/app/match.js`
- Modify: `public/styles/components.css`
- Test: `test/api.test.js`, `test/match.test.js` (or the existing Match Center test file)

Added visible tip-off time/status in fixture rows, pre-game attack/defence and PPG/allowed context in detail responses,
availability evidence counts, and source freshness. Venue/pace remain omitted until the provider supplies them; no values are
invented. The player-independent Match Center list remains intact.

### Task 3: Prediction explanation cards and metric-specific evaluation — complete

**Files:**
- Modify: `public/app/prediction-panels.js`
- Modify: `public/styles/components.css`
- Modify: existing prediction API projection module only if a missing field is proven by a failing test
- Test: `test/api.test.js`, existing prediction-panel tests

Added form, opponent-history, schedule/role, minutes, team-strength, prior-season, availability, and evidence explanations;
added PRA to forecast/actual columns; added separate Minutes/PTS/REB/AST/3PM/PRA evaluation cards. Market line/edge stays
conditional on an explicitly imported market feed.

### Task 4: Mobile, accessibility, and performance polish — complete

**Files:**
- Modify: `public/styles/components.css`
- Modify: `public/app/basketball-lineup.js`, `public/app/prediction-panels.js`
- Modify: existing interaction/motion helper only where needed
- Test: `test/api.test.js` and browser verification

Linked buttons provide keyboard navigation, live inspector/freshness labels are present, existing skeleton/lazy portrait hooks
are retained, reduced-motion CSS disables court transitions, and the compact court plus responsive roster controls avoid page
level overflow.

### Task 5: Documentation and verification — complete

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-11-26-basketball-full-court-lineup-design.md`

README and the lineup spec now document the new context fields, interactions, explanations, and metric interpretation. The
complete Node suite, architecture check, performance smoke test, and browser pass were run; the desktop court, linked row
selection, compact toggle, Match Center context, forecast evidence, and metric cards were visibly verified.
