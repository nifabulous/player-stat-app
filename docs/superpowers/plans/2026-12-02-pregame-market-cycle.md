# Pregame Market Cycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended; or another method) to execute this plan.

**Goal:** Add an auditable pregame workflow that refreshes odds and availability one hour before tipoff, regenerates predictions for those games, and makes market movement, profitability, warmup, and ticket-plan outputs visible to the app.

**Architecture:** Keep provider imports and prediction generation injectable so the cycle can be tested without network access. Reuse immutable `market_lines` snapshots for opening/latest/closing comparisons. Add pure evaluation helpers and narrow HTTP routes instead of growing the main server router. The default lead time is 60 minutes with a 10-minute matching window.

**Tech Stack:** Node.js 22, SQLite, existing Stake/ESPN adapters, plain browser JavaScript, Node test runner.

## Tasks

- [x] Add failing tests for selecting games in the one-hour pregame window and for injected cycle ordering.
- [x] Implement the pregame cycle library and CLI, with a default 60-minute lead time and no-op result when no games qualify.
- [x] Add failing tests for immutable market history, opening/latest/closing line movement, and closing-line value.
- [x] Implement market history and CLV helpers plus a read-only history endpoint.
- [x] Add failing tests for flat-stake market profitability and ROI/yield summaries.
- [x] Implement market profitability evaluation and expose it with prediction evaluation.
- [x] Add failing tests for V6 calibration warmup readiness and health output.
- [x] Add warmup reporting to model health and render it in the predictions health panel.
- [x] Add a read-only ticket-plan action to the predictions UI using the existing bounded ticket planner.
- [x] Add challenger feature metadata for market movement and availability freshness when the existing training export supports it; otherwise document the feature gate without changing training labels.
- [x] Add scripts and operator documentation for running the cycle every five minutes; verify the one-hour default, test suite, and architecture budget.
