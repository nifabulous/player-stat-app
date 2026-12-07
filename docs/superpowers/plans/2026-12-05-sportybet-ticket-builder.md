# SportyBet Ticket Builder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only SportyBet ticket export that turns eligible prediction legs into direct event links and exact market instructions while filtering Manchester United and unsafe lines before browser use.

**Architecture:** Keep `server/ticket-plan.js` responsible for prediction eligibility and exposure limits. Add a pure `server/ticket-export.js` mapper/filter and a narrow `server/ticket-export-route.js`; register the POST route beside `/api/ticket-plan`. Extend the existing prediction-ticket panel to request and render the export, without adding browser automation or any cash-bet action.

**Tech Stack:** Node.js 22 built-in test runner, existing HTTP router, vanilla browser modules, immutable imported market snapshots, no new dependencies.

## Global Constraints

- The export response must include `researchOnly: true`.
- Manchester United fixtures are excluded case-insensitively from home or away names before export.
- Missing event IDs, market labels, stale prices, suspended prices, and odds ≤ 1 are rejected with machine-readable reasons.
- Exporting and copying a ticket must never submit a cash stake or invoke **Place Bet**.
- Existing `/api/ticket-plan` behavior and market-import tests must remain unchanged.

---

### Task 1: Add the pure SportyBet export helper

**Files:**
- Create: `server/ticket-export.js`
- Test: `test/ticket-export.test.js`

**Interfaces:**
- Consumes: an array of normalized or planner-shaped leg objects.
- Produces: `buildTicketExport(rawLegs, options)` returning `{provider, generatedAt, eligible, rejected, groups}`.

- [ ] **Step 1: Write the failing tests**

Add tests that require these exact behaviors:

```js
const {buildTicketExport, sportyBetEventUrl} = require('../server/ticket-export');

test('exports exact SportyBet metadata and a direct event URL', () => {
  const result = buildTicketExport([{
    id: 'leg-a', provider: 'sportybet', eventId: 'sr:match:123',
    homeTeam: 'AZ Alkmaar', awayTeam: 'PSV Eindhoven',
    market: 'btts', marketLabel: 'GG/NG', selection: 'yes', selectionLabel: 'Yes',
    odds: 1.38, capturedAt: '2026-12-05T12:00:00.000Z', stale: false,
  }], {generatedAt: '2026-12-05T12:01:00.000Z'});
  assert.deepEqual(result.eligible[0], {
    id: 'leg-a', provider: 'sportybet', eventId: 'sr:match:123',
    eventUrl: sportyBetEventUrl('sr:match:123', 'AZ Alkmaar', 'PSV Eindhoven'),
    fixture: 'AZ Alkmaar v PSV Eindhoven', market: 'btts', marketLabel: 'GG/NG',
    selection: 'yes', selectionLabel: 'Yes', line: null, odds: 1.38,
    capturedAt: '2026-12-05T12:00:00.000Z',
  });
});

test('rejects Manchester United, stale, suspended, missing-event, and ambiguous legs', () => {
  const result = buildTicketExport([
    {id: 'united', eventId: 'u', homeTeam: 'Manchester United', awayTeam: 'Everton', marketLabel: '1X2', selectionLabel: 'Home', odds: 1.4},
    {id: 'stale', eventId: 's', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4, stale: true},
    {id: 'suspended', eventId: 'x', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4, suspended: true},
    {id: 'no-event', homeTeam: 'A', awayTeam: 'B', marketLabel: 'GG/NG', selectionLabel: 'Yes', odds: 1.4},
    {id: 'ambiguous', eventId: 'a', homeTeam: 'A', awayTeam: 'B', selectionLabel: 'Yes', odds: 1.4},
  ]);
  assert.deepEqual(result.eligible, []);
  assert.deepEqual(Object.fromEntries(result.rejected.map(row => [row.id, row.reasons])), {
    ambiguous: ['missing-market-label'],
    'no-event': ['missing-event-id'],
    stale: ['stale-market'],
    suspended: ['suspended-market'],
    united: ['excluded-team:manchester-united'],
  });
});

test('orders exported legs deterministically and groups by requested ticket', () => {
  const result = buildTicketExport([
    {id: 'b', eventId: 'b', homeTeam: 'B', awayTeam: 'C', marketLabel: '1X2', selectionLabel: 'Away', odds: 1.5, group: 'T100'},
    {id: 'a', eventId: 'a', homeTeam: 'A', awayTeam: 'D', marketLabel: '1X2', selectionLabel: 'Home', odds: 1.4, group: 'T100'},
  ], {generatedAt: '2026-12-05T12:01:00.000Z'});
  assert.deepEqual(result.groups.map(group => [group.name, group.legs.map(leg => leg.id)]), [['T100', ['a', 'b']]]);
});
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `node --test test/ticket-export.test.js`

Expected: FAIL because `server/ticket-export.js` does not exist.

- [ ] **Step 3: Implement the minimal pure helper**

Implement `server/ticket-export.js` with:

```js
'use strict';

const PROVIDER = 'sportybet';
const excludedTeam = /\bmanchester\s+united\b/i;

function safe(value) { return value == null ? '' : String(value).trim(); }
function number(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : null; }
function slug(value) { return safe(value).replace(/&/g, 'and').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
function sportyBetEventUrl(eventId, homeTeam, awayTeam) {
  return `https://www.sportybet.com/ng/sport/football/${slug(homeTeam)}_vs_${slug(awayTeam)}/${encodeURIComponent(safe(eventId))}`;
}

function rejectReasons(leg) {
  if (excludedTeam.test(`${safe(leg.homeTeam)} ${safe(leg.awayTeam)} ${safe(leg.fixture)}`)) return ['excluded-team:manchester-united'];
  if (!safe(leg.eventId)) return ['missing-event-id'];
  if (!safe(leg.marketLabel)) return ['missing-market-label'];
  if (leg.stale) return ['stale-market'];
  if (leg.suspended) return ['suspended-market'];
  if (number(leg.odds) === null || number(leg.odds) <= 1) return ['missing-price'];
  return [];
}

function normalize(leg, index) {
  const raw = leg && typeof leg === 'object' ? leg : {};
  const homeTeam = safe(raw.homeTeam || raw.home || raw.teamName);
  const awayTeam = safe(raw.awayTeam || raw.away || raw.opponentName);
  return {
    id: safe(raw.id) || `leg-${index + 1}`,
    provider: safe(raw.provider).toLowerCase() || PROVIDER,
    eventId: safe(raw.eventId),
    fixture: safe(raw.fixture) || `${homeTeam} v ${awayTeam}`.trim(),
    homeTeam, awayTeam,
    market: safe(raw.market) || null,
    marketLabel: safe(raw.marketLabel),
    selection: safe(raw.selection) || null,
    selectionLabel: safe(raw.selectionLabel || raw.selection),
    line: number(raw.line), odds: number(raw.odds),
    capturedAt: safe(raw.capturedAt) || null,
    stale: Boolean(raw.stale), suspended: Boolean(raw.suspended),
    group: safe(raw.group) || 'default',
  };
}

function buildTicketExport(rawLegs, {generatedAt = new Date().toISOString(), provider = PROVIDER} = {}) {
  if (!Array.isArray(rawLegs) || rawLegs.length < 1) throw new Error('at least one leg is required');
  if (rawLegs.length > 100) throw new Error('at most 100 legs are supported');
  const normalized = rawLegs.map(normalize).filter(leg => leg.provider === String(provider).toLowerCase());
  const eligible = [];
  const rejected = [];
  const ids = new Set();
  for (const leg of normalized) {
    if (ids.has(leg.id)) { rejected.push({...leg, reasons: ['duplicate-id']}); continue; }
    ids.add(leg.id);
    const reasons = rejectReasons(leg);
    if (reasons.length) { rejected.push({...leg, reasons}); continue; }
    const {stale, suspended, group, homeTeam, awayTeam, ...base} = leg;
    eligible.push({...base, eventUrl: sportyBetEventUrl(leg.eventId, homeTeam, awayTeam), fixture: leg.fixture});
  }
  eligible.sort((a, b) => String(a.group).localeCompare(String(b.group)) || String(a.id).localeCompare(String(b.id)));
  rejected.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const groupMap = new Map();
  for (const leg of eligible) {
    const group = normalized.find(item => item.id === leg.id)?.group || 'default';
    if (!groupMap.has(group)) groupMap.set(group, []);
    groupMap.get(group).push(leg);
  }
  return {researchOnly: true, provider: String(provider).toLowerCase(), generatedAt, eligible, rejected,
    groups: [...groupMap.entries()].map(([name, legs]) => ({name, legs}))};
}

module.exports = {buildTicketExport, sportyBetEventUrl};
```

- [ ] **Step 4: Run the focused test to verify it passes**

Run: `node --test test/ticket-export.test.js`

Expected: PASS for all export-helper tests.

### Task 2: Add the read-only export API

**Files:**
- Create: `server/ticket-export-route.js`
- Modify: `server/index.js:31,183,406`
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `{legs, provider, generatedAt}` JSON through `POST /api/ticket-export`.
- Produces: `{researchOnly:true, export:{...}}` or a 400 validation error.

- [ ] **Step 1: Write the failing API tests**

Append tests that POST one eligible SportyBet leg and assert status 200,
`researchOnly === true`, the direct URL, and Manchester United rejection. Add a
second request with a non-JSON body and assert status 400.

- [ ] **Step 2: Run the focused API tests to verify they fail**

Run: `node --test test/api.test.js --test-name-pattern="ticket export"`

Expected: FAIL with a 404 or method-not-allowed response because the route is not registered.

- [ ] **Step 3: Implement the route and registration**

Create `server/ticket-export-route.js`:

```js
'use strict';
const {buildTicketExport} = require('./ticket-export');

function handleTicketExportRequest({body, send}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.legs)) return send(400, {error: 'legs must be an array'});
  try { return send(200, {researchOnly: true, export: buildTicketExport(body.legs, {provider: body.provider, generatedAt: body.generatedAt})}); }
  catch (error) { return send(400, {error: error.message}); }
}
module.exports = {handleTicketExportRequest};
```

Import it in `server/index.js`, allow `POST /api/ticket-export` in the method
guard, read the JSON body using the existing `readJsonBody`, and dispatch the
handler immediately before the existing `/api/ticket-plan` branch.

- [ ] **Step 4: Run the focused API tests and the full server tests**

Run: `node --test test/api.test.js --test-name-pattern="ticket export"` then `npm test`.

Expected: the focused tests pass and the existing suite remains green.

### Task 3: Render the SportyBet checklist in the prediction UI

**Files:**
- Modify: `public/app/core.js:416,449`
- Modify: `public/app/prediction-ticket.js`
- Modify: `public/app/runtime.js:209-212,449`
- Test: `test/prediction-ticket-ui.test.js`

**Interfaces:**
- Consumes: the current `predictionTicketPlan` legs and `/api/ticket-export` response.
- Produces: a bounded “SportyBet ticket” panel with links, labels, rejection reasons, and no stake controls.

- [ ] **Step 1: Write failing UI source tests**

Create `test/prediction-ticket-ui.test.js` that reads the browser modules and
asserts the presence of `loadPredictionTicketExport`, `/api/ticket-export`,
`eventUrl`, `marketLabel`, `selectionLabel`, `researchOnly`, and the text
`no stake placed`. Also run `node --check public/app/prediction-ticket.js`.

- [ ] **Step 2: Run the focused UI tests to verify they fail**

Run: `node --test test/prediction-ticket-ui.test.js`

Expected: FAIL because the export loader and panel do not exist.

- [ ] **Step 3: Implement state, loader, and renderer**

Add `predictionTicketExport:{data:null, loading:false, error:null}` and matching
request token/abort-controller fields to `core.js`. In `prediction-ticket.js`,
derive a payload from `plan.eligible` with provider/event/fixture/market labels,
render a refresh button and grouped rows with anchors using `eventUrl`, and
render rejected rows with their reasons. The panel must include the literal
notice: `Analysis only — verify the current line; no stake placed.`

Post JSON to `/api/ticket-export`; ignore stale responses using the request
token pattern already used by `loadPredictionTicketPlan`. Add refresh cleanup
in `runtime.js` alongside the existing ticket-plan abort/reset logic and route
`data-ticket-export-refresh` through the existing interaction dispatcher.

- [ ] **Step 4: Run UI syntax and focused tests**

Run: `node --check public/app/prediction-ticket.js && node --test test/prediction-ticket-ui.test.js`.

Expected: PASS with no syntax errors.

### Task 4: Verify the workflow and document the operator path

**Files:**
- Modify: `README.md`
- Modify: `docs/market-integration.md`

**Interfaces:**
- Consumes: the API and UI from Tasks 1–3.
- Produces: documented read-only workflow for generating links and using **Book Bet** without staking.

- [ ] **Step 1: Add a focused smoke command**

Run: `npm test`.

Expected: all existing and new tests pass.

- [ ] **Step 2: Document the operator sequence**

Document the exact sequence: refresh imported lines, open Predictions → Ticket
planner, refresh SportyBet ticket, open each direct event link, match the
market/selection/line and current price, use **Book Bet** only if desired, and
never use **Place Bet**. State that rejected legs must be resolved or removed
before relying on a ticket.

- [ ] **Step 3: Run final verification**

Run:

```bash
npm test
node --check public/app/prediction-ticket.js
node --check server/ticket-export.js
```

Expected: all tests pass and both new JavaScript files parse successfully.

- [ ] **Step 4: Record the no-Git limitation**

Because this checkout has no Git metadata, do not claim a commit or PR. Report
the changed files and test commands directly to the user.
