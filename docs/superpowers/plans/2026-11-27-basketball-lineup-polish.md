# Basketball Lineup Board Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Match Center’s basketball lineup read like a professional two-team lineup board with a complete court, larger portraits, deterministic tactical slots, and aligned team detail columns.

**Architecture:** Keep lineup data and availability semantics in the existing Match Center API. Extend the browser lineup module with a reusable court SVG-like HTML layer, deterministic tactical assignment, larger markers, and a two-column team detail renderer; keep event handling delegated in the existing runtime and keep the current box-score tables as the accessible data fallback.

**Tech Stack:** Vanilla browser JavaScript, app-owned CSS, Node `node:test`, existing Motion/reduced-motion helpers, and the current local HTTP server.

## Global Constraints

- Keep the horizontal orientation: Away on the left, Home on the right.
- Never overwrite a player’s verified roster position with a tactical slot.
- A normal five reported starters must occupy five tactical slots; duplicate positions use deterministic adjacent-role fallbacks.
- Do not fabricate a starter when the provider reports fewer than five starters; show the incomplete state.
- Keep bench and unavailable/DNP distinctions, including explicit played-zero versus did-not-play state.
- Preserve keyboard/touch marker selection, `aria-expanded`, `aria-controls`, Escape close, reduced-motion behavior, and the existing box-score tables.
- Use TDD: each new behavior must have a failing test before production code.

---

### Task 1: Add deterministic lineup assignment and detail-column contracts

**Files:**
- Modify: `test/basketball-lineup.test.js`
- Modify: `public/app/basketball-lineup.js`

**Interfaces:**
- `basketballStarterSlots(players)` continues to return `{slots, unassigned, assignments}`.
- Add `basketballLineupGroups(data)` returning `{away: {starters, bench, unavailable}, home: {starters, bench, unavailable}}`.
- Add `basketballTeamDetailColumn(group, side)` returning the two-column detail markup.

- [x] **Step 1: Write failing tests**

Add tests that require every eligible five-starter lineup to have no unassigned starter and require the team detail renderer to include all three groups:

```js
test('fills a missing tactical slot with a duplicate position instead of unassigned', () => {
  const result = basketballStarterSlots([
    {playerId:'pg', name:'Point', started:true, position:'PG'},
    {playerId:'sg', name:'Shooter', started:true, position:'SG'},
    {playerId:'sf', name:'Wing', started:true, position:'SF'},
    {playerId:'c1', name:'Centre one', started:true, position:'C'},
    {playerId:'c2', name:'Centre two', started:true, position:'C'},
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(result.slots).map(([role, player]) => [role, player?.name || null])), {
    PG:'Point', SG:'Shooter', SF:'Wing', PF:'Centre two', C:'Centre one',
  });
  assert.deepEqual(result.unassigned, []);
  assert.equal(result.assignments.get('c2'), 'PF');
});

test('renders away and home starter, bench, and unavailable columns', () => {
  const html = basketballTeamDetailColumn({team:{name:'Away'}, players:[
    {playerId:'a1', name:'Starter', started:true, played:true, position:'PG'},
    {playerId:'a2', name:'Bench', started:false, played:true, position:'SG'},
    {playerId:'a3', name:'Out', started:false, played:false, availabilityStatus:'did-not-play', position:'C'},
  ]}, 'away');
  assert.match(html, /Away/);
  assert.match(html, /Starters/);
  assert.match(html, /Bench/);
  assert.match(html, /Unavailable \/ DNP/);
  assert.match(html, /Starter/);
  assert.match(html, /Bench/);
  assert.match(html, /Out/);
});
```

- [x] **Step 2: Run the focused tests and confirm the expected failure**

Run:

```bash
node --test test/basketball-lineup.test.js --test-name-pattern='fills a missing|renders away and home'
```

Expected: FAIL because the new detail renderer is not exported yet and the assignment contract is not explicitly covered.

- [x] **Step 3: Implement the smallest grouping/detail helpers**

Keep the current starter matching algorithm, expose a normalized team grouping helper, and render one team column with consistent counts and availability copy. The grouping must use `started === true`, `played === false`, and `availabilityStatus === 'did-not-play'` exactly as the existing lineup cards do.

- [x] **Step 4: Run focused tests**

Run the same command and expect PASS.

---

### Task 2: Redraw the horizontal court and enlarge portraits

**Files:**
- Modify: `test/api.test.js`
- Modify: `test/basketball-lineup.test.js`
- Modify: `public/app/basketball-lineup.js`
- Modify: `public/styles/components.css`

**Interfaces:**
- `basketballCourtLineup(data, selectedPlayerId)` keeps its current signature and emits the new court layer plus the two team detail columns.
- Court geometry remains app-owned HTML/CSS and stays horizontally scroll-free on phone widths.

- [x] **Step 1: Write failing source and markup tests**

Require the court to contain explicit geometry hooks and player-card hooks:

```js
test('renders complete court geometry and portrait-first markers', () => {
  const html = basketballCourtLineup({
    game:{homeScore:101, awayScore:98},
    away:{team:{name:'Away'}, players:[{playerId:'a1', name:'Away C', started:true, position:'C'}]},
    home:{team:{name:'Home'}, players:[]},
  }, null);
  for (const hook of ['court-boundary','court-midline','court-center-circle','court-key','court-arc','court-backboard','court-hoop']) assert.match(html, new RegExp(hook));
  assert.match(html, /court-marker-portrait/);
  assert.match(html, /data-layout="horizontal"/);
  assert.match(html, /lineup-team-columns/);
});
```

Extend `test/api.test.js` to require the stylesheet source to contain the geometry classes, larger marker dimensions, and phone media rules.

- [x] **Step 2: Run focused tests and confirm failure**

Run:

```bash
node --test test/basketball-lineup.test.js test/api.test.js --test-name-pattern='complete court|full-court lineup'
```

Expected: FAIL on the new geometry or detail-column hooks.

- [x] **Step 3: Implement court markup**

Update `basketballCourtLineup` so the court contains boundary, midline, centre circle, mirrored keys, free-throw arcs, backboards, and hoops. Keep the scoreboard at the top. Render a marker as a portrait-first card with the player image/initials, compact name, real position, and tactical slot when different.

- [x] **Step 4: Implement responsive CSS**

Use the existing horizontal court as the base, but increase marker portraits on desktop/tablet, keep labels legible, and use a compact phone scale. Add `.lineup-team-columns` as a two-column grid with Away left and Home right; collapse it to one column only below the existing mobile breakpoint. Add focus/selected states without shifting court geometry.

- [x] **Step 5: Run focused tests**

Run the focused command again and expect PASS.

---

### Task 3: Replace the stacked team cards with aligned side-by-side lineup details

**Files:**
- Modify: `public/app/match.js`
- Modify: `public/app/basketball-lineup.js`
- Modify: `public/styles/components.css`
- Modify: `test/api.test.js`

**Interfaces:**
- Match Center still uses `basketballCourtLineup(data, state.match.lineupPlayerId)`.
- Existing box-score tables remain below the lineup board.

- [x] **Step 1: Write a failing integration source test**

Require Match Center’s lineup section to include the full-court renderer and the new team-column hook while retaining the box-score headings and unavailable/DNP wording.

- [x] **Step 2: Implement the composition**

Render the court first, then an aligned two-column section. Each column includes the team header, a compact starters list with tactical slot, a bench list, and an unavailable/DNP list. Keep the existing count badges and availability reason text. Remove the duplicate stacked lineup cards from this section only.

- [x] **Step 3: Add responsive and accessibility polish**

Ensure each team column has a heading, lists remain readable to screen readers, and the mobile layout stacks Away then Home without horizontal overflow.

- [x] **Step 4: Run integration tests**

Run:

```bash
node --test test/basketball-lineup.test.js test/api.test.js test/research-queries.test.js
```

Expected: PASS.

---

### Task 4: Browser verification and regression pass

**Files:**
- Modify: `docs/superpowers/specs/2026-11-26-basketball-full-court-lineup-design.md`
- Modify: `README.md`

- [x] **Step 1: Document the final lineup semantics**

Document that real roster positions and per-game tactical slots are distinct, and that the court never fabricates a starter from the bench.

- [x] **Step 2: Run the full verification suite**

Run:

```bash
npm test
npm run architecture:check
npm run performance:smoke
```

Expected: all tests pass, architecture budgets pass, and performance smoke reports no violations.

- [x] **Step 3: Verify the live browser**

Open Match Center at desktop and phone widths. Confirm: full court markings are visible, portraits are larger, Away is left/Home right, no normal five is unassigned, the two team columns align, DNP reasons remain distinct from played-zero rows, keyboard selection still opens the inspector, and no page-level horizontal scroll appears.

