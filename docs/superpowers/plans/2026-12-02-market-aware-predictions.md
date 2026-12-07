# Market-Aware Prediction Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make NBA forecasts safer and more useful for betting-market analysis by correcting demonstrated residual bias, making odds freshness and missing-market coverage explicit, and providing a constrained ticket-plan helper for singles and same-game multis.

**Architecture:** Keep the rolling-form model and immutable prediction ledger intact. Add point-in-time residual bias metadata beside the existing interval calibration, apply only a bounded correction when the calibration is ready, expose market freshness/coverage as derived metadata, and keep ticket construction as a pure research helper with no wagering side effects. Add a small API route for calculating a ticket plan from caller-supplied recommendation legs.

**Tech Stack:** Node.js 22, CommonJS modules, SQLite, Node built-in test runner, existing prediction and market modules.

## Global Constraints

- Never use post-cutoff odds or outcomes in a pre-game forecast.
- Never convert missing odds, availability, or stat evidence into a zero.
- Keep market import immutable and provider-neutral.
- Ticket helpers must only return research output; they must never place a wager or contact a sportsbook.
- Preserve existing model/version and prediction-ledger compatibility.
- Keep all changes covered by focused tests before implementation, then run the full suite.

## Tasks

- [x] Add point-in-time residual bias fields and bounded estimate correction.
  - Files: `server/prediction-calibration.js`, `server/prediction-generation.js`, `test/prediction-calibration.test.js`, `test/predictions.test.js`.
  - Record residual mean and a bounded correction in calibration snapshots.
  - Correct only when the metric has reached the existing readiness threshold; expose raw estimate and adjustment for auditability.
  - Keep interval widening behavior unchanged.

- [x] Add explicit odds freshness and market coverage metadata.
  - Files: `server/market-math.js`, `server/market-lines.js`, `server/prediction-generation.js`, `test/market-lines.test.js`, `test/predictions.test.js`.
  - Treat future captures and lines older than a configurable pre-game age as stale.
  - Preserve the existing stale-line contract while exposing age/reason where available.
  - Add a `marketCoverage` summary to every player feature snapshot so an empty `markets` object is distinguishable from a clean no-edge slate.

- [x] Add a constrained ticket-plan helper and API surface.
  - Files: new `server/ticket-plan.js`, `server/index.js`, `test/ticket-plan.test.js`, `test/api.test.js`, `README.md`.
  - Filter to fresh, positive-edge, positive-EV legs; cap total legs, same-game legs, and legs per player; prefer distinct games for a multi-game ticket.
  - Return singles, same-game groups, multi-game candidates, and rejection reasons deterministically.
  - Add `GET /api/ticket-plan?legs=<URL-encoded JSON>` as research-only output with bounded input and no external side effects.

- [x] Update user-facing documentation and verification.
  - Files: `README.md`, `docs/market-integration.md`.
  - Document the calibration correction, freshness window, market coverage states, and ticket-plan limits.
  - Run targeted tests after each task, then `npm test` and architecture checks.

