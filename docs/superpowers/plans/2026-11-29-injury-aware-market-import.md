# Injury-Aware Team Projections and Market Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve NBA team forecasts when current availability differs from the recent team sample, and make Stake market lines flow into the existing market-comparison and prediction surfaces through an auditable import path.

**Architecture:** Keep the existing season-to-date team model and player model intact, but add a bounded availability adjustment based on recent player production and game participation. Extend the existing Stake normalizer to accept saved Stake payloads in addition to the live API response, normalize core/team/player markets into the existing `market_lines` table, and expose the imported moneyline snapshot alongside team projections. All market comparisons remain cutoff-aware so only information available before prediction time is used.

**Tech Stack:** Node.js, SQLite via better-sqlite3, Node test runner, existing Stake provider/importer, existing `market_lines` and prediction APIs.

## Global Constraints

- Preserve the existing player prediction and settlement schemas.
- Do not infer an injury adjustment for a player who has not appeared in the recent team sample; long-term absences are already reflected in team history.
- Bound injury adjustments so one report cannot erase a full team forecast; expose the adjustment metadata for auditability.
- Keep imported odds and payloads free of API keys or other secrets in summaries and tests.
- Keep all projections and market comparisons cutoff-aware to avoid look-ahead leakage.
- Use test-driven development: add a focused failing test, run it to observe the failure, implement the smallest change, then run the focused and full suites.

## File Map

- `server/team-prediction.js` — recent player contribution lookup, availability adjustment, adjusted team forecast metadata, moneyline snapshot.
- `server/providers/stake-sportsbook.js` — reusable raw/saved Stake payload extraction and normalization for core, team, and player markets.
- `server/import-stake.js` — `--file` support for saved Stake JSON and safe import summaries.
- `test/team-prediction.test.js` — injury-adjusted team projection coverage.
- `test/market-import.test.js` — saved Stake payload normalization/import coverage.
- `test/predictions.test.js` — market snapshot remains available through prediction/team surfaces.

## Tasks

- [x] Add failing team-projection tests for an unavailable recent contributor, a long-term absence with no recent appearance, and a questionable player receiving a half-weight adjustment.
- [x] Implement recent player contribution and latest availability helpers in `server/team-prediction.js`; subtract only the bounded expected missed production and attach adjustment metadata to each team projection.
- [x] Add a failing test proving a normalized saved Stake payload can import moneyline, spread/total, team-total, and player prop rows while preserving canonical IDs and odds.
- [x] Extend Stake normalization to handle raw/saved payload envelopes and canonical market names for team and player selections without changing the live API path.
- [x] Add `--file <json>` to the Stake importer, validate the file payload, and route it through the same normalizer/import transaction as live responses.
- [x] Include the cutoff-aware moneyline snapshot in team prediction responses and add a regression assertion for its shape.
- [x] Run focused team/market/prediction tests, then the complete `npm test` suite; report any pre-existing failures separately from regressions.

## Validation Commands

```bash
node --test test/team-prediction.test.js test/market-import.test.js test/predictions.test.js
npm test
```

The repository has no Git metadata in the workspace, so validation is test-based rather than commit-based.
