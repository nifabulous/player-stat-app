# SportyBet ticket-builder design

**Date:** 2026-12-05
**Status:** Approved for implementation

## Problem

The prediction planner can rank research legs, but preparing a SportyBet
ticket still requires manually finding an event, scrolling through dynamic
markets, and translating a prediction into the bookmaker's displayed label.
That makes the browser workflow slow and increases the chance of selecting a
wrong line. Manchester United legs also need to be removable before export.

## Goals

- Produce a deterministic, bookmaker-ready checklist from eligible planned
  legs.
- Include a direct SportyBet event URL when an event ID is available.
- Preserve the exact market, selection, line, odds, provider, and capture time
  needed for final browser verification.
- Remove Manchester United fixtures before export, case-insensitively and
  across both home and away team names.
- Reject stale, suspended, missing, or ambiguous prices rather than emitting
  a leg that cannot be verified.
- Keep the workflow read-only: exporting and copying a ticket must never
  place a stake or call a bookmaker's cash-bet action.

## Non-goals

- Automating login, deposits, staking, or the SportyBet **Place Bet** action.
- Guessing an event URL when the provider event ID or route is unavailable.
- Replacing the existing probability/EV gates in the ticket planner.
- Persisting a mutable bookmaker slip; imported market snapshots remain the
  source of truth and remain timestamped.

## Architecture

The existing `buildTicketPlan` remains responsible for eligibility, ordering,
and exposure limits. A new pure export layer maps eligible legs to provider
metadata and applies bookmaker-specific safety filters:

1. Normalize each leg and identify its provider and event ID.
2. Apply the Manchester United exclusion to fixture/team names.
3. Reject missing event IDs, missing market labels, stale prices, suspended
   prices, and invalid odds.
4. Build the SportyBet event URL from the event ID and a safe slug when the
   provider is SportyBet.
5. Return deterministic ticket groups, rejected legs with machine-readable
   reasons, and a generated-at timestamp.

The export layer is independent of the browser. The browser only consumes its
output to open links, select the named market, verify the current displayed
price, and use **Book Bet** if the user chooses. It must not submit a cash
stake.

## Data contract

Each exported leg contains:

```json
{
  "id": "leg-1",
  "provider": "sportybet",
  "eventId": "sr:match:123",
  "eventUrl": "https://www.sportybet.com/ng/sport/football/.../sr:match:123",
  "fixture": "Home v Away",
  "market": "btts",
  "marketLabel": "GG/NG",
  "selection": "yes",
  "selectionLabel": "Yes",
  "line": null,
  "odds": 1.38,
  "capturedAt": "2026-12-05T12:00:00.000Z"
}
```

The endpoint returns `researchOnly: true`, the exported groups, rejected legs,
and the export timestamp. A CSV-friendly representation may be provided by
the UI, but JSON remains the canonical response.

## API and UI

- Add a read-only `POST /api/ticket-export` endpoint accepting the planned
  legs and optional provider/group settings.
- Keep the existing `/api/ticket-plan` endpoint unchanged for compatibility.
- Add a SportyBet ticket panel beside the ticket planner with:
  - export/refresh action;
  - grouped legs and total leg count;
  - copyable direct event links;
  - copyable market/selection instructions;
  - rejected-leg reasons;
  - an explicit “analysis only; verify current line; no stake placed” notice.

## Error handling and freshness

The exporter returns a valid response with rejected legs when individual legs
are unsafe. It returns HTTP 400 only for malformed input. Odds captured after
the forecast cutoff or outside the existing freshness window are rejected as
stale. Suspended or non-numeric odds are rejected as unavailable. The UI must
show these reasons instead of silently dropping them.

## Testing and verification

- Unit tests cover normalization, Manchester United exclusion, event URL
  generation, deterministic ordering, and each rejection reason.
- API tests cover the response contract, malformed input, and the explicit
  `researchOnly` flag.
- Existing ticket-plan and market-import tests must remain green.
- Manual verification checks that exported links open the expected event and
  that no browser interaction invokes **Place Bet**.

## Rollout

Implement the pure export helper and tests first, then the API route, then the
panel. Keep the browser workflow optional until the export output is stable.
