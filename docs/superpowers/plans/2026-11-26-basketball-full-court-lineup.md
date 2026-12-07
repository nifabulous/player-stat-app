# Basketball Full-Court Interactive Lineup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the basketball Match Center’s side-by-side lineup lists with a responsive full-court lineup that places starters by role and supports accessible player inspection.

**Architecture:** Add a small browser module for basketball-position normalization, tactical starter-slot assignment, court markup, and the selected-player inspector. Keep Match Center data loading and existing box-score tables in `public/app/match.js`; keep delegated interactions in `public/app/runtime.js`; keep court geometry in `public/styles/components.css`. The verified position import updates the existing canonical position/read-model tables and preserves roster-only players through the canonical rebuild.

**Tech Stack:** Vanilla browser JavaScript loaded through the existing module loader, app-owned CSS, Node’s built-in `node:test`, existing Motion helpers, and the existing CUA browser verification flow.

## Global Constraints

- Use the existing Match Center detail payload; do not add a provider or database table.
- Use `started === true` for starters; keep unavailable/DNP players out of the court.
- Normalize exact and combined positions deterministically; use adjacent tactical fallbacks for duplicate positions and never label a tactical fallback as the player's real position.
- Keep the existing bench, unavailable/DNP lists, and box-score tables.
- Player markers must be keyboard and touch accessible buttons with `aria-expanded` and `aria-controls` when selected.
- The court and inspector must not introduce horizontal scrolling on a 375px viewport.
- Respect reduced-motion preferences and existing app motion helpers.
- Follow the project’s TDD rule: each behavior gets a failing test before production code.

## Files and boundaries

- Create `public/app/basketball-lineup.js`: pure position normalization plus court/inspector markup. It exposes `window.PSLBasketballLineup` in the browser and CommonJS exports in Node tests.
- Modify `server/index.js`: allowlist the new browser module so the existing static asset route serves it and fingerprints it with the rest of the app.
- Modify `public/app/module-loader.js`: load the new module before `match.js` for the `match` view.
- Modify `public/app/match.js`: call the new court renderer, pass the selected player id, and preserve existing bench/DNP rendering and tables.
- Modify `public/app/core.js`: add `lineupPlayerId` to match state and reset it with detail state.
- Modify `public/app/runtime.js`: delegate marker selection, close, and Escape handling; preserve `lineupPlayerId` when loading or refreshing a match.
- Modify `public/styles/components.css`: add responsive court, marker, inspector, selected/focus, and reduced-motion styles.
- Create `test/basketball-lineup.test.js`: position normalization, slot assignment, and court/inspector markup contracts.
- Modify `test/module-loader.test.js`: assert the new browser module is part of the match module chain.
- Modify `test/api.test.js`: assert the page source includes court markup, role labels, accessible marker hooks, and the inspector hook.

---

### Task 1: Add tested position normalization and starter-slot assignment

**Files:**
- Create: `test/basketball-lineup.test.js`
- Create: `public/app/basketball-lineup.js`

**Interfaces:**
- Produces `normalizeBasketballPosition(value) -> {code, label, generic}` where `code` is one of `PG`, `SG`, `SF`, `PF`, `C`, `G`, `F`, or `UN`.
- Produces `basketballStarterSlots(players) -> {slots: {PG, SG, SF, PF, C}, unassigned: Player[]}`.
- `basketballStarterSlots` considers only `started === true` players who are not `played === false` and not `availabilityStatus === 'did-not-play'`; duplicate specific roles go to `unassigned` in source order.

- [x] **Step 1: Write the failing unit tests**

Add this test file with deterministic fixtures:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {normalizeBasketballPosition, basketballStarterSlots} = require('../public/app/basketball-lineup');

test('normalizes exact and combined basketball positions without guessing generic roles', () => {
  assert.deepEqual(normalizeBasketballPosition('PG'), {code:'PG', label:'Point guard', generic:false});
  assert.deepEqual(normalizeBasketballPosition('SF/PF'), {code:'SF', label:'Small forward', generic:false});
  assert.deepEqual(normalizeBasketballPosition('C-F'), {code:'C', label:'Centre', generic:false});
  assert.deepEqual(normalizeBasketballPosition('G'), {code:'G', label:'Guard', generic:true});
  assert.deepEqual(normalizeBasketballPosition('F'), {code:'F', label:'Forward', generic:true});
  assert.deepEqual(normalizeBasketballPosition(null), {code:'UN', label:'Unassigned', generic:true});
});

test('assigns one starter per specific court role and keeps duplicates or generic roles unassigned', () => {
  const players = [
    {name:'Point', started:true, position:'PG'},
    {name:'Shooter', started:true, position:'SG'},
    {name:'Wing', started:true, position:'SF/PF'},
    {name:'Power', started:true, position:'PF'},
    {name:'Centre', started:true, position:'C'},
    {name:'Second guard', started:true, position:'G'},
    {name:'Second point', started:true, position:'PG'},
    {name:'DNP', started:true, position:'SG', played:false, availabilityStatus:'did-not-play'},
  ];
  const result = basketballStarterSlots(players);
  assert.deepEqual(Object.fromEntries(Object.entries(result.slots).map(([role, player]) => [role, player?.name || null])), {
    PG:'Point', SG:'Shooter', SF:'Wing', PF:'Power', C:'Centre',
  });
  assert.deepEqual(result.unassigned.map(player => player.name), ['Second guard', 'Second point']);
});
```

- [x] **Step 2: Run the focused test and verify the expected failure**

Run:

```bash
node --test test/basketball-lineup.test.js
```

Expected: FAIL because `public/app/basketball-lineup.js` does not exist yet.

- [x] **Step 3: Implement the smallest pure helper module**

Implement the UMD-style boundary used elsewhere in the browser modules:

```js
(function exposeBasketballLineup(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else if (root) root.PSLBasketballLineup = factory(root);
})(typeof window === 'object' ? window : null, function(){
  const ROLES = Object.freeze({PG:'Point guard', SG:'Shooting guard', SF:'Small forward', PF:'Power forward', C:'Centre', G:'Guard', F:'Forward', UN:'Unassigned'});
  const SPECIFIC = new Set(['PG','SG','SF','PF','C']);
  // Return the first recognized specific role in a provider label such as SF/PF or C-F.
  function normalizeBasketballPosition(value){
    const tokens = String(value ?? '').trim().toUpperCase().split(/[\/\-\s]+/).filter(Boolean);
    const code = tokens.find(token => SPECIFIC.has(token)) || (tokens.includes('G') ? 'G' : tokens.includes('F') ? 'F' : 'UN');
    return {code, label:ROLES[code], generic:!SPECIFIC.has(code)};
  }
  function basketballStarterSlots(players){
    const slots = Object.fromEntries([...SPECIFIC].map(role => [role, null]));
    const unassigned = [];
    for (const player of Array.isArray(players) ? players : []) {
      if (player.started !== true || player.played === false || player.availabilityStatus === 'did-not-play') continue;
      const role = normalizeBasketballPosition(player.position || player.pos);
      if (SPECIFIC.has(role.code) && !slots[role.code]) slots[role.code] = player;
      else unassigned.push(player);
    }
    return {slots, unassigned};
  }
  return {normalizeBasketballPosition, basketballStarterSlots};
});
```

The implementation must trim and uppercase input, split combined labels on `/`, `-`, and whitespace, accept an exact specific role, preserve generic `G`/`F`, and return `UN` for empty or unknown values.

- [x] **Step 4: Run the focused tests and verify they pass**

Run:

```bash
node --test test/basketball-lineup.test.js
```

Expected: PASS for both normalization and slot-assignment tests.

---

### Follow-up: verified roster positions and tactical flexibility

The 2026/27 roster worksheet is imported with:

- `server/import-basketball-positions.js` — parses the verified and missing-player CSVs, creates stable canonical identities for roster-only players, upserts `player_positions`, and writes the reviewed override evidence.
- `data/player-position-overrides.json` — 535 verified 2026/27 position records with Basketball-Reference provenance and review notes.
- `docs/basketball-player-positions-2026-27.md` — regenerated worksheet showing the post-import state.
- `server/rebuild-basketball-history.js` — prefers verified positions over provider line labels and retains roster-only players in the current read model.

The lineup matcher now uses a maximum assignment with a primary-role-first pass and adjacent tactical fallbacks (`PG↔SG`, `SF↔PF`, `C↔PF`). The marker and inspector explain when a player is occupying a tactical slot different from the verified roster position. Daily provider evidence cannot overwrite a higher-priority `verified` position record.

---

### Task 2: Render the full-court markup and selected-player inspector

**Files:**
- Modify: `public/app/basketball-lineup.js`
- Modify: `public/app/match.js`
- Modify: `test/basketball-lineup.test.js`
- Modify: `test/api.test.js`

**Interfaces:**
- Produces `basketballCourtLineup(data, selectedPlayerId) -> string`, where `data` is the existing `{game, home, away}` Match Center payload.
- Produces `basketballPlayerMarker(player, side, slot, selected) -> string` with `data-blineup-player`, `aria-label`, `aria-expanded`, and `aria-controls`.
- Produces `basketballLineupInspector(data, selectedPlayerId) -> string`, returning an empty string when no player is selected.
- Internal `renderCourtHalf(team, side, selectedPlayerId) -> string` renders the five role labels, assigned markers, the unassigned lane, and the incomplete-lineup note for one team.
- `match.js` calls `basketballCourtLineup(data, state.match.lineupPlayerId)` before the existing bench/DNP cards and box-score tables.

- [ ] **Step 1: Add failing markup-contract tests**

Extend `test/basketball-lineup.test.js` with a small payload and assertions:

```js
const {basketballCourtLineup, basketballLineupInspector} = require('../public/app/basketball-lineup');

test('renders both teams on one accessible full court with all five role labels', () => {
  const html = basketballCourtLineup({
    game:{homeScore:101, awayScore:98},
    away:{team:{name:'Away'}, players:[
      {playerId:'a1', name:'Away PG', started:true, position:'PG', points:12, minutes:28, counts:{reb:3, ast:4, tpm:2}},
    ]},
    home:{team:{name:'Home'}, players:[]},
  }, null);
  for (const role of ['PG','SG','SF','PF','C']) assert.match(html, new RegExp(`>${role}<`));
  assert.match(html, /class="basketball-court/);
  assert.match(html, /data-blineup-player="a1"/);
  assert.match(html, /aria-controls="basketball-lineup-inspector"/);
  assert.match(html, /provider lineup incomplete/i);
});

test('renders a selected player inspector with box-score fields', () => {
  const html = basketballLineupInspector({
    home:{team:{name:'Home'}, players:[{playerId:'h1', name:'Home C', started:true, position:'C', minutes:31, points:20, counts:{reb:9, ast:2, tpm:1}}]},
    away:{team:{name:'Away'}, players:[]},
  }, 'h1');
  assert.match(html, /id="basketball-lineup-inspector"/);
  assert.match(html, /Home C/);
  assert.match(html, />REB</);
  assert.match(html, />3PM</);
});
```

Also extend the page-source test in `test/api.test.js` so it requires `/app/basketball-lineup.js` in the lazy source list and asserts `/basketball-court/`, `/data-blineup-player/`, each role token as a word boundary (`PG`, `SG`, `SF`, `PF`, `C`), and `basketball-lineup-inspector`.

- [ ] **Step 2: Run the focused tests and verify the expected failure**

Run:

```bash
node --test test/basketball-lineup.test.js test/api.test.js
```

Expected: FAIL because the renderer functions and court markup do not exist yet.

- [ ] **Step 3: Implement the renderer in the focused module**

Add these renderer responsibilities to `public/app/basketball-lineup.js`:

```js
function basketballPlayerMarker(player, side, slot, selected){
  const role = normalizeBasketballPosition(player.position || player.pos);
  const picture = typeof playerPic === 'function' ? playerPic(player.playerId, player.name, role.code, 'xs') : '';
  return `<button type="button" class="court-marker${selected ? ' is-selected' : ''}" data-blineup-player="${escId(player.playerId)}" data-blineup-side="${side}" data-blineup-slot="${slot}" aria-expanded="${String(selected)}" aria-controls="basketball-lineup-inspector" aria-label="${escLabel(player.name)}, ${escLabel(role.label)}, ${escLabel(side)} starter"><span class="court-marker-role">${escLabel(role.code)}</span>${picture}<b>${escLabel(player.name)}</b></button>`;
}

function basketballCourtLineup(data, selectedPlayerId){
  const away = renderCourtHalf(data.away, 'away', selectedPlayerId);
  const home = renderCourtHalf(data.home, 'home', selectedPlayerId);
  const selected = basketballLineupInspector(data, selectedPlayerId);
  return `<div class="basketball-court-shell"><div class="basketball-court" aria-label="Full court lineup"><div class="court-scoreboard"><span>${escLabel(data.away.team.name)} · Away</span><b>${scoreText(data.game.awayScore)}–${scoreText(data.game.homeScore)}</b><span>${escLabel(data.home.team.name)} · Home</span></div>${away}${home}<div class="court-midline" aria-hidden="true"></div></div>${selected}</div>`;
}

function basketballLineupInspector(data, selectedPlayerId){
  const player = [...(data.home?.players || []), ...(data.away?.players || [])].find(row => String(row.playerId) === String(selectedPlayerId));
  if (!player) return '';
  const role = normalizeBasketballPosition(player.position || player.pos);
  const counts = player.counts || {};
  return `<aside id="basketball-lineup-inspector" class="court-inspector" tabindex="-1" aria-live="polite"><div><b>${escLabel(player.name)}</b><span>${escLabel(role.label)} · ${player.started === true ? 'Starter' : 'Rostered'}</span></div><dl><div><dt>MIN</dt><dd>${numberText(player.minutes)}</dd></div><div><dt>PTS</dt><dd>${numberText(player.points)}</dd></div><div><dt>REB</dt><dd>${numberText(counts.reb)}</dd></div><div><dt>AST</dt><dd>${numberText(counts.ast)}</dd></div><div><dt>3PM</dt><dd>${numberText(counts.tpm)}</dd></div></dl><button type="button" class="btn btn-sm" data-blineup-close="${escId(player.playerId)}">Close player details</button></aside>`;
}
```

Use existing app helpers (`esc`, `playerPic`, `fmtInt`) when present in the browser, with local safe formatting in the Node-test path. Define local fallbacks `escLabel(value)`, `escId(value)`, `numberText(value)`, and `scoreText(value)` so the CommonJS tests never depend on browser globals. Escape ids and labels before writing attributes. The generated court must include explicit `Away` and `Home` labels, a scoreboard band, a `.court-half` for each side, role labels for all five positions, and a text note when fewer than five starters are available.

`renderCourtHalf` must render the role labels in this fixed order: `PG`, `SG`, `SF`, `PF`, `C`. It places the home half with `data-side="home"` and the away half with `data-side="away"`; both halves use the same role labels so the visual is easy to scan. A marker is emitted only when its slot has a player. The unassigned lane lists generic, duplicate, and unknown starters by name and keeps them out of a guessed role.

- [ ] **Step 4: Replace only the lineup presentation in `match.js`**

Keep `basketballLineupRows` and the existing bench/unavailable grouping as the accessible list fallback. Replace the current detail assembly:

```js
<section class="card gap"><div class="cardhead"><h3>Lineups</h3><span class="dataset-meta">Starters, bench and availability</span></div><div class="grid2 lineup-grid">${basketballLineupCard(data.home)}${basketballLineupCard(data.away)}</div></section>
```

with:

```js
<section class="card gap"><div class="cardhead"><h3>Lineups</h3><span class="dataset-meta">Full court · starters, bench and availability</span></div>
  ${basketballCourtLineup(data, state.match.lineupPlayerId)}
  <div class="grid2 lineup-grid">${basketballLineupCard(data.home)}${basketballLineupCard(data.away)}</div>
</section>
```

- [ ] **Step 5: Run focused tests and verify they pass**

Run:

```bash
node --test test/basketball-lineup.test.js test/api.test.js
```

Expected: PASS with the full-court and inspector source contracts present.

---

### Task 3: Wire selection, close, focus, and match-state reset

**Files:**
- Modify: `public/app/core.js`
- Modify: `public/app/runtime.js`
- Modify: `public/app/match.js`
- Modify: `test/api.test.js`

**Interfaces:**
- `state.match.lineupPlayerId` is either a canonical player id or `null`.
- Marker clicks toggle selection; `data-blineup-close` and Escape clear it.
- Existing refresh, back, sport-switch, and dataset-switch paths reset the selection.

- [ ] **Step 1: Add a failing interaction source-contract test**

In `test/api.test.js`, assert the combined page/module source includes `lineupPlayerId`, `data-blineup-close`, `data-blineup-player`, and an Escape branch. This fails until the state and delegated interactions exist.

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
node --test test/api.test.js
```

Expected: FAIL on the missing selection state or event hooks.

- [ ] **Step 3: Add the state field and reset it consistently**

Add `lineupPlayerId:null` to the initial/reset match state in `public/app/core.js` and to every match-state assignment in `public/app/runtime.js` and `public/app/match.js`, including `data-open-game`, `data-bmatch`, back-to-list, football match transitions, and async Match Center load success/error states. When a new game id is opened, initialize it to `null`.

- [ ] **Step 4: Add delegated marker interaction**

Inside the existing document click handler, before generic button branches, add:

```js
if (d.blineupPlayer) {
  state.match.lineupPlayerId = state.match.lineupPlayerId === d.blineupPlayer ? null : d.blineupPlayer;
  renderMatchCenter();
  requestAnimationFrame(() => document.querySelector('#basketball-lineup-inspector')?.focus());
  return;
}
if (d.blineupClose !== undefined) {
  state.match.lineupPlayerId = null;
  renderMatchCenter();
  document.querySelector(`[data-blineup-player="${CSS.escape(d.blineupClose)}"]`)?.focus();
  return;
}
```

Add a document `keydown` listener that clears the selected player only when `event.key === 'Escape'` and `state.match.lineupPlayerId` is set while the basketball Match Center is open.

- [ ] **Step 5: Run focused tests and verify they pass**

Run:

```bash
node --test test/api.test.js test/view-state.test.js
```

Expected: PASS, with existing URL behavior unchanged because lineup selection is intentionally ephemeral and not serialized.

---

### Task 4: Add the responsive court and inspector styles

**Files:**
- Modify: `public/styles/components.css`
- Modify: `test/api.test.js`

**Interfaces:**
- Court markup uses `.basketball-court-shell`, `.basketball-court`, `.court-half`, `.court-role`, `.court-marker`, `.court-scoreboard`, and `#basketball-lineup-inspector`.

- [ ] **Step 1: Add a failing style-contract assertion**

Extend the styles test to require the components stylesheet to contain `.basketball-court`, `.court-marker`, `.court-marker:focus-visible`, `.court-marker.is-selected`, and a `prefers-reduced-motion` rule.

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
node --test test/api.test.js
```

Expected: FAIL until the new selectors are present.

- [ ] **Step 3: Add app-owned court geometry**

Add a focused component block with these behaviors:

```css
.basketball-court-shell{display:grid;gap:12px}
.basketball-court{position:relative;aspect-ratio:1/1.58;overflow:hidden;border:1px solid var(--line-strong);border-radius:20px;background:linear-gradient(90deg,color-mix(in srgb,var(--primary) 9%,var(--surface)),color-mix(in srgb,var(--secondary) 8%,var(--surface)));isolation:isolate}
.court-half{position:absolute;left:0;right:0;height:50%;}
.court-half.away{left:0}.court-half.home{right:0}
.court-half::before{content:"";position:absolute;inset:10%;border:1px solid color-mix(in srgb,var(--text) 22%,transparent);border-radius:50%}
.court-midline{position:absolute;left:0;right:0;top:50%;border-top:1px solid color-mix(in srgb,var(--text) 24%,transparent)}
.court-marker{position:absolute;transform:translate(-50%,-50%);min-width:68px;max-width:94px;padding:5px 6px;border:1px solid var(--line-strong);border-radius:12px;background:var(--surface);color:var(--text);box-shadow:0 5px 14px color-mix(in srgb,var(--text) 12%,transparent);cursor:pointer}
.court-marker.is-selected,.court-marker:focus-visible{border-color:var(--primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary) 24%,transparent)}
@media (max-width:640px){.basketball-court{border-radius:16px}.court-marker{min-width:58px;max-width:76px;padding:4px;font-size:11px}.court-inspector{position:static}}
@media (prefers-reduced-motion:reduce){.court-marker{transition:none!important}}
```

Add deterministic role positioning using `data-side` and `data-blineup-slot`: on the away half, place PG at 22%/52%, SG at 42%/28%, SF at 42%/74%, PF at 70%/28%, and C at 70%/74%; mirror those horizontal coordinates for the home half so both teams face the centre line. Keep the unassigned lane above the separated incomplete-lineup note. Add actual court landmarks—not just a background gradient—including the centre circle, two painted-key rectangles, two three-point arcs, two hoops/backboards, and the baseline/sideline frame. These should be nested decorative elements or pseudo-elements with `aria-hidden="true"`; they must not intercept clicks. Add the scoreboard, inspector, role-label, selected-state, and text styles without putting fixed pixel widths on the court itself. Use `overflow-wrap:anywhere` for long names and keep the inspector in normal flow on phones.

- [ ] **Step 4: Run focused tests and verify they pass**

Run:

```bash
node --test test/api.test.js
```

Expected: PASS with all required court selectors present.

---

### Task 5: Integrate the module loader and finish regression coverage

**Files:**
- Modify: `public/app/module-loader.js`
- Modify: `test/module-loader.test.js`
- Modify: `test/api.test.js`
- Modify: `test/basketball-lineup.test.js`

- [ ] **Step 1: Add the failing module-loader assertion**

Require the match module list to equal:

```js
['/app/prediction-core.js', '/app/history.js', '/app/profile.js', '/app/basketball-lineup.js', '/app/match.js']
```

- [ ] **Step 2: Run the focused test and verify it fails**

Run:

```bash
node --test test/module-loader.test.js
```

Expected: FAIL because the new module is not in the chain.

- [ ] **Step 3: Wire the module before Match Center**

Insert `/app/basketball-lineup.js` immediately before `/app/match.js` in the `MODULES.match` array, and add `basketball-lineup.js` to `APP_MODULES` in `server/index.js` so the static route serves it. Keep the existing lazy loading behavior and asset versioning unchanged.

- [ ] **Step 4: Run the focused tests and verify they pass**

Run:

```bash
node --test test/module-loader.test.js test/basketball-lineup.test.js test/api.test.js
```

Expected: PASS.

---

### Task 6: Full verification and browser QA

**Files:**
- Modify only if a verification issue is found: the files listed above.

- [ ] **Step 1: Run the complete test suite**

Run:

```bash
npm test
npm run architecture:check
npm run performance:smoke
```

Expected: all tests pass, architecture reports no budget violations, and performance smoke reports no violations.

- [ ] **Step 2: Verify the desktop court in the running app**

Open basketball Match Center directly, open a completed game with lineups, and confirm:

1. One horizontal full court is visible with Away on the left and Home on the right.
2. The five role labels PG, SG, SF, PF, and C are visible on both halves.
3. Starter markers sit in their mirrored role slots; duplicates/generic positions appear in the unassigned lane without overlapping the incomplete-lineup note.
4. Clicking a marker highlights it and opens the inspector with minutes, points, rebounds, assists, and 3PM.
5. Clicking the marker again or pressing Escape closes the inspector.
6. Bench and unavailable/DNP groups and box scores remain below.

- [ ] **Step 3: Verify mobile and keyboard behavior**

At 375px wide, confirm no horizontal scroll, the inspector moves below the court, long names wrap or truncate safely, and Tab/Enter/Escape can select and close a player without losing focus.

- [ ] **Step 4: Verify missing-data behavior**

Open a fixture with no supplied lineup and a game with incomplete positions. Confirm the existing provider-not-supplied message remains accurate, no player is assigned to a guessed role, and the tables still render.

- [ ] **Step 5: Record the completed result**

Update the implementation plan checkboxes with the commands and observed pass counts. If the repository is initialized later, commit the finished feature as `feat: add interactive basketball full-court lineups`; this workspace currently has no Git metadata, so do not fabricate a commit hash.

---

## Self-review

- **Spec coverage:** Full-court geometry, role slots, deterministic normalization, generic/unknown fallback, inspector interaction, accessibility state, reduced motion, responsive behavior, existing tables, incomplete/no-lineup states, and browser verification are covered by Tasks 1–6.
- **Placeholder scan:** No `TBD`, `TODO`, or unspecified “handle edge cases” steps remain; each task names the file, interface, test command, and expected result.
- **Type consistency:** `normalizeBasketballPosition`, `basketballStarterSlots`, `basketballPlayerMarker`, `basketballCourtLineup`, and `basketballLineupInspector` are introduced in Task 1/2 and reused with the same signatures later.
- **Scope:** No server or data-provider changes are included; the plan stays within the approved visual and interaction layer.

## Execution record

- Completed Tasks 1–6 inline.
- `npm test`: **371 passed**.
- `npm run architecture:check`: **PASS (88 source files within budget)**.
- `npm run performance:smoke`: **PASS**, with no budget violations.
- Browser verification: full court, role labels, compact player markers, inspector selection, Escape close, and focus return all verified in the running Match Center.
- The project directory has no Git metadata, so no commit hash was created.

## Post-approval layout revision

- The approved reference was updated to a horizontal court: Away occupies the left half, Home occupies the right half, with a vertical centre line and mirrored role slots.
- The scoreboard remains a compact top band and the existing bench/DNP lists stay below the court.
- The incomplete-lineup note is separated from the unassigned-player lane so sparse provider data remains readable.
- Added `scripts/export-basketball-positions.js` and `docs/basketball-player-positions-2026-27.md` to make current position review repeatable.
