# Basketball Market Coverage and Prediction Completeness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the basketball data contract, UI, prediction engine, and training exports to cover Stake-style player/team markets, while ensuring every Match Center fixture on a requested date appears in the prediction slate.

**Architecture:** Keep raw provider counts in canonical `counts_json`; derive composite markets from those counts in the server and browser. Add optional personal-foul and first-quarter points fields without invalidating historical rows. Make prediction generation date-aware so a target date bypasses the rolling per-team horizon cap. Keep bookmaker lines as a separate, timestamped input rather than treating them as outcomes.

**Tech Stack:** Node.js CommonJS, native `node:sqlite`, vanilla browser JavaScript, Node test runner, Python challenger training export.

## Global Constraints

- Preserve existing historical rows and provider behavior when a new field is unavailable.
- Do not scrape or place bets through Stake; market data must be imported through an explicit provider-neutral boundary.
- Keep prediction coverage deterministic and testable by date.
- Run targeted tests first, then the complete test suite and a production-style prediction dry run.

## Tasks

- [x] Add failing tests for new count keys, derived markets, date-targeted prediction coverage, and slate inclusion of games without player forecasts.
- [x] Extend the basketball count contract with personal fouls and first-quarter points, normalize provider values when available, and keep missing values nullable.
- [x] Add shared server-side derived-market helpers and use them in game-log/research/prediction data paths.
- [x] Add player profile/Game Log/Against Opponent columns and team aggregate metrics for turnovers, blocks, personal fouls, first-quarter points, and the requested combinations.
- [x] Extend prediction generation, persisted training rows, and challenger feature schema for the new metrics; make sparse metrics return `null` rather than fabricated zero forecasts.
- [x] Add target-date generation (`--date YYYY-MM-DD`) and merge Match Center games into the daily slate even when no player forecast rows exist.
- [x] Add a documented market-line ingestion boundary and market-vs-model feature plan; do not couple predictions directly to Stake page scraping.
- [x] Verify with focused tests, the full test suite, an app restart, and a query showing all target-date fixtures are represented.

## Verification Commands

```bash
npm test
npm run predict -- --date 2026-11-28
curl -fsS http://localhost:3000/api/slate?sport=basketball&date=2026-11-28
```
