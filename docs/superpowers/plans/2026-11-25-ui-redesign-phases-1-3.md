# Player Stat Lab UI redesign: phases 1 to 3 implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move Player Stat Lab onto the approved C2 design: design tokens with light and dark themes, a new app bar and navigation, and the Players and Player profile screens.

**Architecture:** The app is one page, `public/index.html`, with inline CSS and JavaScript, served by `server/index.js`. Phase 1 moves the CSS into `public/styles/` behind a token file, so existing rules keep working while the colours change. Phase 2 rebuilds the app bar and navigation. Phase 3 adds small pure helpers in `public/player-views.js` (tested in Node) and restyles the Players and Player profile screens. Data, API routes and the URL view-state format do not change.

**Tech Stack:** Node.js 22.13+ (no npm dependencies), `node:test` for tests, plain HTML, CSS custom properties, vanilla JavaScript. No build step.

**Spec:** `docs/superpowers/specs/2026-11-25-ui-redesign-design.md`. Section numbers below refer to it.

## Global Constraints

- Node 22.13 or newer. No npm dependencies. No build step. Run tests with `npm test`.
- No changes to `/api/*` routes, the database, the importers, or the response data.
- The URL view-state keys stay exactly as they are: `sport`, `view`, `dataset`, `player`, `game`, `pq`, `fixture`, `team`, `date`, `status`, `pmin`, `psort`, `pdir` (spec section 8).
- Keep every element ID, `data-*` attribute, and function name that `test/api.test.js` asserts against the page text. Before removing or renaming anything, run `grep -o 'assert.match(text, /[^/]*/' test/api.test.js` and check the list.
- Hue tokens (`--primary`, `--secondary`, `--tertiary`, `--accent`, `--oat`, `--cactus`) are fills and marks only. Text on a hue is `--text-on-hue` (`#141413`). Coloured text (status words, coloured numbers) uses the text variants `--primary-text`, `--tertiary-text` and `--accent-text`, which are defined in Task 1 and pass 4.5:1 on every surface.
- Font sizes are limited to the scale in spec section 4.4: 11, 12, 13, 14, 15, 17, 22, 26, 28, 36, 38, 40, 44, 50 px.
- Commit steps are replaced by checkpoints. This directory is not a git repository (see Findings below).

## Findings from inspection (read before starting)

1. **`public/index.html` is changing while this plan is written.** It was 2,521 lines at the start of the design work, 2,696 lines when the spec was written, and 2,772 lines now. Renderers have moved. Every anchor in this plan is a search string, not a line number. Before Task 1, run `wc -l public/index.html` and record the value. Before Task 3, confirm with the user that no one else is editing the page, or pause phases until they agree.
2. **Last-five W/D/L chips are not available for football.** Game results come from `GET /api/players/:id/games`, which is used for basketball canonical data only (`state.detail`). Football profiles have match-rating form (`p.form`). This plan keeps the existing form tiles, restyled. W/D/L chips are deferred until football game results exist. Spec section 6.2 assumed results for both sports.
3. **Shooting card and goals-minus-xG bars are deferred** to phase 3b. Spec section 6.2 includes them. The fields exist (`sh`, `sot`, `gxg`, `xg90`), but the layout decision is not made. Phase 3 includes the pass-accuracy ring and the opponent heat table.
4. **The existing percentile radar and metrics table stay** below the new hero. They are existing features and are not in the mockup.
5. **Non-text contrast is below 3:1 in two places.** Sky `#6A9BCC` on white is 2.9:1. Clay `#D97757` on ivory `#FAF9F5` is 3.0:1. Every data mark in the approved design is labelled with its value, so no information is carried by colour alone. The contrast test in Task 1 checks text pairs only.
6. **Name clash for `--accent`.** The current stylesheet uses `--accent` for the teal primary. The spec uses `--accent` for fig. Task 3 rewrites every `var(--accent)` in the old rules to `var(--primary)` before the new token is introduced.
7. **There is no global search.** The ⌘K pill focuses the Players search box (`#q`) and switches to Players.
8. **Desktop navigation is five plus More** (spec open question 1, default accepted). The approved desktop mockup showed six top items. Data health moves under More.
9. **No git repository.** Commit steps are replaced by test checkpoints. To get commits, run `git init` first and ask for approval before committing.
10. **Hues used as text fail contrast.** The current stylesheet colours text with the hues: 8 uses of the teal accent, 4 of the orange series, 4 of the green and 3 of the red (for example `.health-status.good`, `.prediction-table .actual`, `.health-status.warn`). Mapped straight to the new hues, these are 2.5:1 to 3.8:1 on the page. Task 1 adds text variants that pass, and Task 3 maps coloured text to them before it maps fills.
12. **Pass-accuracy minimum scales with the dataset (decided 2026-11-25).** The floor is the lower of 900 minutes and half the highest minutes in the loaded data. The live 2024/25 data tops out at 630 minutes, so a fixed 900 hid the tile. Full seasons still get 900.
11. **Baseline test count is not fixed.** `npm test` reported 214 passing when planning began and 215 at review time, so the test count changed while this plan was written. Record the baseline at the start of execution and count from there. The plan uses "baseline plus N" throughout.

## File Structure

- Create `public/styles/theme.css`: design tokens for light and dark, plus legacy aliases used by the existing JavaScript (`--s1` to `--s3`).
- Create `public/styles/app.css`: the existing layout and component rules, moved out of `index.html` and renamed to the new tokens.
- Create `public/styles/components.css`: new component rules for the app bar, navigation, highlights, profile hero, and mobile tab bar. Each task appends its own block.
- Create `public/player-views.js`: pure helpers (highlight picking, heat alpha, ring dash). Works in Node and in the browser.
- Create `test/theme-tokens.test.js`: token and contrast tests.
- Create `test/player-views.test.js`: helper tests.
- Modify `server/index.js`: serve the three stylesheets and `player-views.js`.
- Modify `test/api.test.js`: route and page-text tests.
- Modify `public/index.html`: head links, app bar, navigation, highlights section, profile hero, opponent card, and the wiring for each.

---

## Phase 1: Tokens and stylesheet split

### Task 1: Token stylesheet and token tests

**Files:**
- Create: `public/styles/theme.css`
- Test: `test/theme-tokens.test.js`

**Interfaces:**
- Produces: CSS custom properties `--page`, `--surface`, `--surface-2`, `--row-sel`, `--line`, `--line-strong`, `--text`, `--text-2`, `--hero`, `--hero-text`, `--primary`, `--secondary`, `--tertiary`, `--accent`, `--oat`, `--cactus`, `--text-on-hue`, `--display`, `--body`, `--mono`, and legacy `--s1`, `--s2`, `--s3`.

- [ ] **Step 1: Write the failing test**

Create `test/theme-tokens.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles', 'theme.css'), 'utf8');

// Body of the first rule whose selector starts at `selector`. Stops at the first closing brace, so
// it is only used for flat blocks. The media query is checked with its nested rule separately.
function blockBody(selector) {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing block: ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function hexTokens(body) {
  const tokens = {};
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})\s*;/g)) tokens[m[1]] = m[2];
  return tokens;
}

// WCAG 2.x relative luminance and contrast ratio.
function luminance(hex) {
  const channels = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const light = hexTokens(blockBody(':root{'));
const darkExplicit = hexTokens(blockBody(':root[data-theme="dark"]{'));
const darkMedia = hexTokens(blockBody('@media (prefers-color-scheme:dark)'));

const DARK_REQUIRED = ['page', 'surface', 'surface-2', 'row-sel', 'line', 'line-strong', 'text', 'text-2', 'hero', 'hero-text',
  'primary-text', 'tertiary-text', 'accent-text'];
const LIGHT_REQUIRED = [...DARK_REQUIRED, 'primary', 'secondary', 'tertiary', 'accent', 'oat', 'cactus', 'text-on-hue'];
const HUES = ['primary', 'secondary', 'tertiary', 'accent', 'oat', 'cactus'];

const TEXT_PAIRS = [
  ['text', 'page'], ['text', 'surface'], ['text', 'surface-2'], ['text', 'row-sel'],
  ['text-2', 'page'], ['text-2', 'surface'], ['text-2', 'surface-2'], ['text-2', 'row-sel'],
  ['hero-text', 'hero'],
  ['primary-text', 'page'], ['primary-text', 'surface'], ['primary-text', 'surface-2'], ['primary-text', 'row-sel'],
  ['tertiary-text', 'page'], ['tertiary-text', 'surface'], ['tertiary-text', 'surface-2'], ['tertiary-text', 'row-sel'],
  ['accent-text', 'page'], ['accent-text', 'surface'], ['accent-text', 'surface-2'], ['accent-text', 'row-sel'],
  ['text-on-hue', 'primary'], ['text-on-hue', 'secondary'], ['text-on-hue', 'tertiary'],
  ['text-on-hue', 'accent'], ['text-on-hue', 'oat'], ['text-on-hue', 'cactus'],
];

test('light tokens define every role in the spec', () => {
  for (const name of LIGHT_REQUIRED) assert.match(light[name] ?? '', /^#[0-9A-F]{6}$/i, `--${name} missing`);
});

test('dark tokens redefine every surface and text role, in both the OS query and the explicit switch', () => {
  for (const block of [darkExplicit, darkMedia]) {
    for (const name of DARK_REQUIRED) assert.ok(block[name], `--${name} missing in a dark block`);
  }
});

test('the OS dark query and the explicit dark switch define the same colours', () => {
  for (const name of DARK_REQUIRED) assert.equal(darkMedia[name], darkExplicit[name], `--${name}`);
});

test('hue roles are the same in light and dark', () => {
  for (const name of HUES) {
    for (const block of [darkExplicit, darkMedia]) {
      if (block[name]) assert.equal(block[name], light[name], `--${name}`);
    }
  }
});

test('text pairs meet WCAG AA (4.5:1) in light mode', () => {
  for (const [fg, bg] of TEXT_PAIRS) {
    assert.ok(contrast(light[fg], light[bg]) >= 4.5, `${fg} on ${bg} is ${contrast(light[fg], light[bg]).toFixed(2)}`);
  }
});

test('text pairs meet WCAG AA (4.5:1) in dark mode', () => {
  const tokens = {...light, ...darkExplicit};
  for (const [fg, bg] of TEXT_PAIRS) {
    assert.ok(contrast(tokens[fg], tokens[bg]) >= 4.5, `${fg} on ${bg} is ${contrast(tokens[fg], tokens[bg]).toFixed(2)}`);
  }
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/theme-tokens.test.js`
Expected: FAIL with `ENOENT: no such file or directory, open '.../public/styles/theme.css'`

- [ ] **Step 3: Create the token stylesheet**

Create `public/styles/theme.css`:

```css
/* Design tokens for Player Stat Lab. Spec: docs/superpowers/specs/2026-11-25-ui-redesign-design.md, section 4.
   Light values are the default. Dark values apply when the OS asks for dark (unless data-theme="light") or when data-theme="dark" is set. */
:root{
  --page:#FAF9F5; --surface:#FFFFFF; --surface-2:#F0EEE6; --row-sel:#F5F4ED;
  --line:#E8E6DC; --line-strong:#DEDCD1;
  --text:#141413; --text-2:#5E5D59;
  --hero:#141413; --hero-text:#FFFFFF;
  --primary:#D97757; --secondary:#6A9BCC; --tertiary:#788C5D; --accent:#C46686;
  --oat:#E3DACC; --cactus:#BCD1CA; --text-on-hue:#141413;
  --primary-text:#A4482B; --tertiary-text:#4F6234; --accent-text:#953A5E;
  /* Legacy names read by the existing JavaScript (COLORS in index.html). Remove once that code uses the new names. */
  --s1:var(--primary); --s2:var(--secondary); --s3:var(--tertiary);
  --display:"Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --body:"Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,Menlo,monospace;
  color-scheme:light;
}
@media (prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    --page:#141413; --surface:#1F1E1D; --surface-2:#262624; --row-sel:#262624;
    --line:#30302E; --line-strong:#3D3D3A;
    --text:#FFFFFF; --text-2:#A8A8A8;
    --hero:#262624; --hero-text:#FFFFFF;
    --primary-text:#E38A6A; --tertiary-text:#B4C78F; --accent-text:#EC9FBB;
    color-scheme:dark;
  }
}
:root[data-theme="dark"]{
  --page:#141413; --surface:#1F1E1D; --surface-2:#262624; --row-sel:#262624;
  --line:#30302E; --line-strong:#3D3D3A;
  --text:#FFFFFF; --text-2:#A8A8A8;
  --hero:#262624; --hero-text:#FFFFFF;
  --primary-text:#E38A6A; --tertiary-text:#B4C78F; --accent-text:#EC9FBB;
  color-scheme:dark;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/theme-tokens.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`, and the pass count is the pre-flight baseline plus 6 new tests.

---

### Task 2: Serve the stylesheets

**Files:**
- Create: `public/styles/app.css` (empty placeholder for now)
- Create: `public/styles/components.css` (empty placeholder for now)
- Modify: `server/index.js` (add a constant after `const PAGE = ...`, and a route after the `/view-state.js` route)
- Test: `test/api.test.js` (add one test after the `serves the refresh-safe view state helper` test)

**Interfaces:**
- Consumes: `public/styles/theme.css` from Task 1.
- Produces: `GET /styles/theme.css`, `GET /styles/app.css`, `GET /styles/components.css` with `text/css`. Other names under `/styles/` return 404.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add this test directly after the test named `serves the refresh-safe view state helper as JavaScript`:

```js
test('serves the design stylesheets as CSS and rejects other names', () => withServer(seeded, async base => {
  for (const name of ['theme.css', 'app.css', 'components.css']) {
    const res = await fetch(`${base}/styles/${name}`);
    assert.equal(res.status, 200, name);
    assert.match(res.headers.get('content-type'), /^text\/css/);
  }
  const theme = await (await fetch(`${base}/styles/theme.css`)).text();
  assert.match(theme, /--primary:#D97757/);
  assert.equal((await fetch(`${base}/styles/server.js`)).status, 404);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="design stylesheets" test/api.test.js`
Expected: FAIL. The `/styles/app.css` request returns 404 (the route does not exist yet).

- [ ] **Step 3: Add the route**

In `server/index.js`, directly after the line `const PAGE = path.join(PUBLIC_DIR, 'index.html');`, add:

```js
const STYLESHEETS = new Set(['theme.css', 'app.css', 'components.css']);
```

In the request handler, directly after the `if (url.pathname === '/view-state.js') { ... }` block, add:

```js
    if (url.pathname.startsWith('/styles/')) {
      const name = url.pathname.slice('/styles/'.length);
      if (!STYLESHEETS.has(name)) return send(res, 404, {error: 'not found'});
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'styles', name), 'utf8'), 'text/css; charset=utf-8');
    }
```

Create the two placeholders:

```bash
mkdir -p public/styles
printf '/* Base layout and existing component rules. Tokens live in theme.css. */\n' > public/styles/app.css
printf '/* New component rules. Each redesign task appends its block here. */\n' > public/styles/components.css
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test --test-name-pattern="design stylesheets" test/api.test.js`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`.

---

### Task 3: Move the page CSS into app.css and link the stylesheets

**Files:**
- Modify: `public/styles/app.css` (overwritten by the migration script)
- Modify: `public/index.html` (remove the inline `<style>` block, add two stylesheet links, replace the font link, rename `var(--accent)`)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `theme.css` from Task 1 and the route from Task 2.
- Produces: the page loads `/styles/theme.css` and then `/styles/app.css`. The old `--bg`, `--ink`, `--muted`, `--soft`, `--accent-ink` names are gone from the page.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add this test after the test named `the page exposes refresh-safe URL view state hooks`:

```js
test('the page loads the stylesheets instead of inlining them', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /<link rel="stylesheet" href="\/styles\/theme\.css">/);
  assert.match(text, /<link rel="stylesheet" href="\/styles\/app\.css">/);
  assert.match(text, /<link rel="stylesheet" href="\/styles\/components\.css">/);
  assert.doesNotMatch(text, /<style>/);
  assert.doesNotMatch(text, /--bg:#/);
  assert.doesNotMatch(text, /var\(--accent\)/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="loads the stylesheets" test/api.test.js`
Expected: FAIL (`<style>` is still present).

- [ ] **Step 3: Record the current file state**

Run: `wc -l public/index.html && grep -c "<style>" public/index.html && grep -c "var(--accent)" public/index.html`
Expected: one `<style>` tag. Note the line count in your report. If it differs from the value recorded in Findings, stop and ask the user before continuing.

- [ ] **Step 4: Run the migration script once**

From the project root, run this one-off script. It removes the old token blocks, moves the remaining CSS into `app.css` with the new names, replaces the inline style block with two links, and switches the font link to Plus Jakarta Sans and JetBrains Mono.

```bash
node <<'EOF'
const fs = require('node:fs');
const file = 'public/index.html';
let html = fs.readFileSync(file, 'utf8');
const open = html.indexOf('<style>');
const close = html.indexOf('</style>');
if (open < 0 || close < 0) throw new Error('style block not found');
let css = html.slice(open + '<style>'.length, close);

// Removes one rule, including nested braces, and the newline after it.
function removeBlock(text, token) {
  const i = text.indexOf(token);
  if (i < 0) throw new Error(`missing ${token}`);
  let depth = 0;
  let j = text.indexOf('{', i);
  for (; j < text.length; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}') { depth--; if (depth === 0) break; }
  }
  let end = j + 1;
  if (text[end] === '\n') end++;
  return text.slice(0, i) + text.slice(end);
}

css = css.replace(/\/\* Data-first layout[\s\S]*?\*\/\n/, '');
css = removeBlock(css, ':root{');
css = removeBlock(css, '@media (prefers-color-scheme:dark){');
css = removeBlock(css, ':root[data-theme="dark"]{');

// Coloured text first, so text never picks up a hue. Fills and borders are renamed below.
const textRenames = [
  ['color:var(--good)', 'color:var(--tertiary-text)'],
  ['color:var(--bad)', 'color:var(--accent-text)'],
  ['color:var(--s2)', 'color:var(--primary-text)'],
  ['color:var(--s1)', 'color:var(--primary-text)'],
  ['color:var(--s3)', 'color:var(--tertiary-text)'],
  ['color:var(--accent)', 'color:var(--primary-text)'],
];
for (const [from, to] of textRenames) css = css.split(from).join(to);

const renames = [
  ['var(--accent-ink)', 'var(--text-on-hue)'],
  ['var(--accent)', 'var(--primary)'],
  ['var(--bg)', 'var(--page)'],
  ['var(--ink)', 'var(--text)'],
  ['var(--muted)', 'var(--text-2)'],
  ['var(--soft)', 'var(--surface-2)'],
  ['var(--s1)', 'var(--primary)'],
  ['var(--s2)', 'var(--secondary)'],
  ['var(--s3)', 'var(--tertiary)'],
  ['var(--good)', 'var(--tertiary)'],
  ['var(--bad)', 'var(--accent)'],
];
for (const [from, to] of renames) css = css.split(from).join(to);
fs.writeFileSync('public/styles/app.css', `/* Base layout and existing component rules. Tokens live in theme.css. */\n${css.trim()}\n`);

html = html.slice(0, open) + '<link rel="stylesheet" href="/styles/theme.css">\n<link rel="stylesheet" href="/styles/app.css">\n<link rel="stylesheet" href="/styles/components.css">' + html.slice(close + '</style>'.length);
html = html.replace(/<link href="https:\/\/fonts\.googleapis\.com\/css2\?family=Barlow[^"]*" rel="stylesheet">/,
  '<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">');
html = html.split('var(--accent-ink)').join('var(--text-on-hue)').split('var(--accent)').join('var(--primary)');
fs.writeFileSync(file, html);
console.log('migrated');
EOF
```

- [ ] **Step 5: Verify the migration**

Run: `grep -c "<style>" public/index.html; grep -c "var(--accent" public/index.html; grep -c "Barlow" public/index.html; grep -c "color:var(--\(good\|bad\|s[123]\|accent\))" public/styles/app.css`
Expected: `0`, `0`, `0`, `0`. The second check is on `index.html` only: `app.css` correctly uses `var(--accent)` for the fig fills. The last check confirms no coloured text still uses a hue. Then run `node --test --test-name-pattern="loads the stylesheets" test/api.test.js` and expect PASS.

- [ ] **Step 6: Visual check**

Start the server on a copy of the database so the real file is not touched:

```bash
cp data/app.db data/preview-copy.db
PSL_DB=data/preview-copy.db PORT=3100 npm start
```

Open `http://localhost:3100` at 1280 px. Expected: the page renders in the light theme with the ivory background, clay active sport pill, and the new font. Stop the server with Ctrl-C and run `rm data/preview-copy.db`.

- [ ] **Step 7: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`.

---

### Task 4: Colour theme toggle

**Files:**
- Modify: `public/index.html` (head script, a toggle button in the header, the toggle logic before the Teams view marker)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Produces: `localStorage['psl-theme']` (`'light'` or `'dark'`, or unset), `document.documentElement[data-theme]`, and a `button#themeToggle` with `aria-pressed`.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add after the stylesheet test from Task 3:

```js
test('the page includes a colour theme toggle that remembers the choice', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /id="themeToggle"/);
  assert.match(text, /psl-theme/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="colour theme toggle" test/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Add the early theme script to the head**

In `public/index.html`, directly before the line `<link rel="stylesheet" href="/styles/theme.css">`, insert:

```html
<script>
(function(){try{var t=localStorage.getItem('psl-theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t);}}catch(e){}})();
</script>
```

This runs before the stylesheets load, so the page does not flash the wrong theme.

- [ ] **Step 4: Add the toggle button to the header**

In `public/index.html`, in the header, directly after the element `<label class="switch"><input type="checkbox" id="adv"> Advanced metrics</label>`, insert:

```html
    <button type="button" class="btn theme-toggle" id="themeToggle" aria-pressed="false">Dark mode</button>
```

- [ ] **Step 5: Add the toggle logic**

In `public/index.html`, directly before the comment line `/* ---- Teams view ---- */`, insert:

```js
/* ---- Colour theme ---- */
function currentTheme(){
  const explicit = document.documentElement.getAttribute('data-theme');
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function syncThemeToggle(){
  const dark = currentTheme() === 'dark';
  const btn = document.getElementById('themeToggle');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(dark));
  btn.textContent = dark ? 'Light mode' : 'Dark mode';
}
function toggleTheme(){
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('psl-theme', next); } catch (e) { /* private window or blocked storage: the choice applies for this page only */ }
  syncThemeToggle();
}
document.getElementById('themeToggle')?.addEventListener('click', toggleTheme);
syncThemeToggle();
```

- [ ] **Step 6: Append the component rule**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Colour theme toggle */
.theme-toggle{font-size:13px;padding:7px 12px}
EOF
```

- [ ] **Step 7: Run the test to verify it passes**

Run: `node --test --test-name-pattern="colour theme toggle" test/api.test.js`
Expected: PASS.

- [ ] **Step 8: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`.

---

### Task 5: Phase 1 visual checkpoint

**Files:** none changed.

- [ ] **Step 1: Run the full suite**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`.

- [ ] **Step 2: Check both themes**

Use the same copy-of-database procedure as Task 3, Step 6. At 1280 px, check the Players view in light mode, then click the header toggle and check dark mode. Compare against the approved C2 Players artboard. Expected: page and card colours match the tokens, and the sport pill and focus ring are clay. Note any differences in your report.

---

## Phase 2: App bar and navigation

### Task 6: App bar with the ⌘K search pill

**Files:**
- Modify: `public/index.html` (replace the `<header class="top">` element, add the search wiring before the Teams marker)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `renderAll()`, `DATA`, `state.view`, `$()`, and the existing `#q` search input.
- Produces: `button#cmdk`, `span.mark`, and `focusPlayerSearch()`.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the app bar has the search shortcut and keeps the sport, dataset and advanced controls', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /id="cmdk"/);
  assert.match(text, /data-sport="football"/);
  assert.match(text, /id="dataset"/);
  assert.match(text, /id="adv"/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="search shortcut" test/api.test.js`
Expected: FAIL (`id="cmdk"` is not present).

- [ ] **Step 3: Replace the header markup**

In `public/index.html`, replace the whole `<header class="top">` element (from `<header class="top">` to its closing `</header>`) with:

```html
<header class="top">
  <div class="wrap">
    <div class="brand"><span class="mark" aria-hidden="true">PS</span><span>Player Stat Lab<small>Football and basketball · live and historical data</small></span></div>
    <button type="button" class="cmdk" id="cmdk" aria-keyshortcuts="Control+K Meta+K"><span>Search players or clubs</span><kbd>⌘K</kbd></button>
    <div class="spacer"></div>
    <div class="seg" role="group" aria-label="Sport">
      <button type="button" data-sport="football" aria-pressed="true">Football</button>
      <button type="button" data-sport="basketball" aria-pressed="false">Basketball</button>
    </div>
    <label class="dataset-picker">Dataset
      <select id="dataset" class="field" aria-label="Dataset" disabled><option>Loading datasets…</option></select>
    </label>
    <span id="datasetMeta" class="dataset-meta"></span>
    <label class="switch"><input type="checkbox" id="adv"> Advanced metrics</label>
    <button type="button" class="btn theme-toggle" id="themeToggle" aria-pressed="false">Dark mode</button>
  </div>
</header>
```

- [ ] **Step 4: Add the search wiring**

In `public/index.html`, directly before the comment line `/* ---- Teams view ---- */`, insert:

```js
/* ---- Search shortcut ---- */
function focusPlayerSearch(){
  if (!DATA) return;
  if (state.view !== 'players') { state.view = 'players'; renderAll(); }
  $('#q')?.focus();
}
$('#cmdk')?.addEventListener('click', focusPlayerSearch);
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); focusPlayerSearch(); }
});
```

- [ ] **Step 5: Append the component rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* App bar */
.brand{display:flex;align-items:center;gap:10px}
.brand .mark{width:28px;height:28px;border-radius:50%;background:var(--primary);color:var(--text-on-hue);display:grid;place-items:center;font:800 12px/1 var(--display);flex:0 0 28px}
.cmdk{display:flex;align-items:center;gap:10px;min-width:260px;height:36px;padding:0 10px 0 14px;border:1px solid var(--line-strong);border-radius:999px;background:var(--surface);color:var(--text-2);font:inherit;font-size:13px;cursor:pointer}
.cmdk kbd{margin-left:auto;font:500 11px var(--mono);border:1px solid var(--line-strong);border-bottom-width:2px;border-radius:5px;padding:0 5px;color:var(--text-2)}
@media (max-width:640px){.cmdk{min-width:0;flex:1}}
EOF
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node --test --test-name-pattern="search shortcut" test/api.test.js`
Expected: PASS.

- [ ] **Step 7: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`.

---

### Task 7: Five destinations and a More menu

**Files:**
- Modify: `public/index.html` (replace the `<nav class="tabs">` element, update the tab-state line in `renderAll`, add the More-menu wiring)
- Modify: `public/styles/app.css` (one selector rename)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `state.view`, `renderAll()`, and the existing click handler that reads `data-tab`.
- Produces: `[data-more-toggle]`, `#moreMenu`, and `[aria-current="page"]` on the active `[data-tab]` button.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the navigation shows five destinations and keeps the rest under More', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /data-more-toggle/);
  assert.match(text, /id="moreMenu"/);
  const menu = text.slice(text.indexOf('id="moreMenu"'), text.indexOf('</nav>'));
  for (const tab of ['leaders', 'history', 'match', 'health']) assert.match(menu, new RegExp(`data-tab="${tab}"`));
  const top = text.slice(text.indexOf('class="tabs"'), text.indexOf('id="moreMenu"'));
  for (const tab of ['players', 'teams', 'compare', 'predictions']) assert.match(top, new RegExp(`data-tab="${tab}"`));
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="five destinations" test/api.test.js`
Expected: FAIL (`data-more-toggle` is not present).

- [ ] **Step 3: Replace the navigation markup**

In `public/index.html`, replace the whole `<nav class="tabs">` element (from `<nav class="tabs">` to its closing `</nav>`) with:

```html
<nav class="tabs" aria-label="Sections">
  <div class="wrap">
    <div class="tabs-main" role="tablist">
      <button type="button" role="tab" data-tab="players" aria-selected="true" aria-current="page">Players</button>
      <button type="button" role="tab" data-tab="teams" aria-selected="false">Teams</button>
      <button type="button" role="tab" data-tab="compare" aria-selected="false">Compare <span id="cmpCount"></span></button>
      <button type="button" role="tab" data-tab="predictions" aria-selected="false">Predictions</button>
      <div class="more">
        <button type="button" data-more-toggle aria-haspopup="true" aria-expanded="false" aria-controls="moreMenu">More</button>
        <div id="moreMenu" class="more-menu" hidden>
          <button type="button" data-tab="leaders">Leaders</button>
          <button type="button" data-tab="history">History compare</button>
          <button type="button" data-tab="match">Match Center</button>
          <button type="button" data-tab="health">Data health</button>
        </div>
      </div>
    </div>
  </div>
</nav>
```

The `player` view has no button. It opens from a player name, and the Players button stays highlighted while it is open.

- [ ] **Step 4: Update the tab-state line in renderAll**

In `public/index.html`, inside `renderAll()`, replace the line:

```js
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === state.view)));
```

with:

```js
  const activeTab = state.view === 'player' ? 'players' : state.view;
  document.querySelectorAll('[data-tab]').forEach(b => {
    const on = b.dataset.tab === activeTab;
    if (b.getAttribute('role') === 'tab') b.setAttribute('aria-selected', String(on));
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
```

- [ ] **Step 5: Add the More-menu wiring**

In `public/index.html`, directly before the comment line `/* ---- Teams view ---- */`, insert:

```js
/* ---- More menu ---- */
function setMoreOpen(open){
  const menu = document.getElementById('moreMenu');
  const btn = document.querySelector('[data-more-toggle]');
  if (!menu || !btn) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}
document.querySelector('[data-more-toggle]')?.addEventListener('click', () => {
  setMoreOpen(document.getElementById('moreMenu')?.hidden !== false);
});
document.addEventListener('click', e => {
  if (e.target.closest('#moreMenu [data-tab]')) { setMoreOpen(false); return; }
  if (!e.target.closest('.more')) setMoreOpen(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMoreOpen(false); });
```

- [ ] **Step 6: Replace the selector in app.css**

Run:

```bash
sed -i '' 's/\.tabs button\[aria-selected="true"\]/.tabs button[aria-current="page"]/' public/styles/app.css
grep -c 'aria-current="page"' public/styles/app.css
```

Expected: `1`. (macOS `sed -i ''`. On Linux, drop the empty string after `-i`.)

- [ ] **Step 7: Append the navigation rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Navigation: five destinations plus More */
.tabs .wrap{overflow:visible}
.tabs .tabs-main{display:flex;gap:4px;align-items:stretch}
.tabs svg{display:none}
.more{position:relative}
.more-menu{position:absolute;top:100%;right:0;z-index:30;min-width:220px;display:flex;flex-direction:column;background:var(--surface);border:1px solid var(--line-strong);border-radius:12px;padding:6px;margin-top:6px}
.more-menu[hidden]{display:none}
.more-menu button{text-align:left;padding:10px 12px;border:0;background:none;border-radius:8px;font:inherit;color:var(--text);cursor:pointer}
.more-menu button:hover{background:var(--surface-2)}
EOF
```

- [ ] **Step 8: Run the test to verify it passes**

Run: `node --test --test-name-pattern="five destinations" test/api.test.js`
Expected: PASS.

- [ ] **Step 9: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. Then check by hand: open the More menu, press Escape, and confirm it closes. Click Data health inside More and confirm the view opens and More closes.

---

### Task 8: Mobile bottom tab bar

**Files:**
- Modify: `public/index.html` (add icons to the four top-level tab buttons and the More button)
- Modify: `public/styles/components.css` (append the mobile rules)

**Interfaces:**
- Consumes: the markup from Task 7.
- Produces: at 640 px and below, the navigation is a fixed bottom bar with five equal cells.

- [ ] **Step 1: Add icons to the top-level buttons**

In `public/index.html`, change the four top-level tab buttons and the More button so that each starts with an SVG icon (the same paths as the mockup):

```html
      <button type="button" role="tab" data-tab="players" aria-selected="true" aria-current="page"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>Players</button>
      <button type="button" role="tab" data-tab="teams" aria-selected="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>Teams</button>
      <button type="button" role="tab" data-tab="compare" aria-selected="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>Compare <span id="cmpCount"></span></button>
      <button type="button" role="tab" data-tab="predictions" aria-selected="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>Predictions</button>
```

and change the More toggle to:

```html
        <button type="button" data-more-toggle aria-haspopup="true" aria-expanded="false" aria-controls="moreMenu"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>More</button>
```

- [ ] **Step 2: Append the mobile rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Mobile: fixed bottom tab bar (640 px and below) */
@media (max-width:640px){
  .tabs{position:fixed;left:0;right:0;bottom:0;z-index:20;border-top:1px solid var(--line);border-bottom:0;background:var(--surface)}
  .tabs .wrap{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));padding:0 8px;gap:0}
  .tabs .tabs-main{display:contents}
  .tabs svg{display:block}
  .tabs button{display:flex;flex-direction:column;align-items:center;gap:4px;width:100%;min-height:56px;padding:8px 2px 10px;font-size:11px;border-bottom:0;color:var(--text-2)}
  .tabs button[aria-current="page"]{color:var(--text)}
  .more-menu{position:fixed;left:12px;right:12px;bottom:72px;top:auto;min-width:0}
  main{padding-bottom:96px}
}
EOF
```

- [ ] **Step 3: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. Then check at 390 px (same copy-of-database procedure as Task 3, Step 6): five equal cells at the bottom, More opens a menu above the bar, and the content is not hidden under the bar.

---

## Phase 3: Players and Player profile

### Task 9: Highlight helpers, route, and highlight row

**Files:**
- Create: `public/player-views.js`
- Create: `test/player-views.test.js`
- Modify: `server/index.js` (one route after the `/view-state.js` route)
- Modify: `public/index.html` (script tag, highlights section, `renderHighlights`, first line of `renderPlayers`)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Produces: `PlayerViews.pickHighlights(players, sport)` returns up to four `{key, label, tone, value, player}` objects. `PlayerViews.heatAlpha(value, max)` returns 0, 0.25, 0.4, 0.5 or 0.6. `PlayerViews.ringDash(percent)` returns a two-number `stroke-dasharray` string for radius 40. `PlayerViews.leaderOf(players, key, minMinutes)`.

- [ ] **Step 1: Write the failing helper tests**

Create `test/player-views.test.js`:

```js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {pickHighlights, heatAlpha, ringDash, leaderOf} = require('../public/player-views');

const squad = [
  {name: 'A', team: 'T1', pos: 'FW', val: {g: 13, a: 4, min: 1412, pc: 78.4}},
  {name: 'B', team: 'T2', pos: 'MF', val: {g: 5, a: 9, min: 1260, pc: 88.9}},
  {name: 'C', team: 'T3', pos: 'DF', val: {g: 1, a: 2, min: 400, pc: 95}},
  {name: 'D', team: 'T4', pos: 'GK', val: {g: null, a: null, min: 1620, pc: 61.5}},
];

test('football highlights pick the leader for each tile, in order', () => {
  const tiles = pickHighlights(squad, 'football');
  assert.deepEqual(tiles.map(t => t.key), ['goals', 'assists', 'minutes', 'pass']);
  assert.equal(tiles[0].player.name, 'A');
  assert.equal(tiles[1].player.name, 'B');
  assert.equal(tiles[2].player.name, 'D');
});

test('pass accuracy needs 900 minutes, so a short-minutes outlier is ignored', () => {
  const pass = pickHighlights(squad, 'football').find(t => t.key === 'pass');
  assert.equal(pass.player.name, 'B');
});

test('the pass floor drops for a partial season, so a short-minutes player can still lead', () => {
  const partial = [
    {name: 'X', team: 'T1', pos: 'MF', val: {g: 2, a: 1, min: 600, pc: 90}},
    {name: 'Y', team: 'T2', pos: 'FW', val: {g: 5, a: 0, min: 630, pc: 70}},
  ];
  const pass = pickHighlights(partial, 'football').find(t => t.key === 'pass');
  assert.equal(pass.player.name, 'X');
});

test('basketball shows no highlight row yet', () => {
  assert.deepEqual(pickHighlights(squad, 'basketball'), []);
});

test('leaderOf skips missing values and applies the minutes floor only when asked', () => {
  assert.equal(leaderOf(squad, 'g').value, 13);
  assert.equal(leaderOf([{val: {}}], 'g'), null);
  assert.equal(leaderOf(squad, 'pc', 900).player.name, 'B');
});

test('heat alpha steps up with the share of the column maximum', () => {
  assert.equal(heatAlpha(0, 10), 0);
  assert.equal(heatAlpha(2, 10), 0.25);
  assert.equal(heatAlpha(4, 10), 0.4);
  assert.equal(heatAlpha(6, 10), 0.5);
  assert.equal(heatAlpha(9, 10), 0.6);
  assert.equal(heatAlpha(null, 10), 0);
});

test('ring dash fills to the percentage and clamps out-of-range values', () => {
  assert.equal(ringDash(50), '125.7 251.3');
  assert.equal(ringDash(0), '0.0 251.3');
  assert.equal(ringDash(150), '251.3 251.3');
  assert.equal(ringDash(undefined), '0.0 251.3');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test test/player-views.test.js`
Expected: FAIL with `Cannot find module '../public/player-views'`.

- [ ] **Step 3: Create the helper module**

Create `public/player-views.js`:

```js
'use strict';
// Wrapped in a function so the top-level names stay private: classic browser scripts share one global scope,
// and view-state.js already declares `api` there.
(function () {
'use strict';
// Pure helpers for the player views. No DOM access, so they run in Node tests and in the browser.

const PASS_MIN_MINUTES = 900;

// The player with the highest value for a key. Players with no value, or below the minutes floor, are skipped.
function leaderOf(players, key, minMinutes = 0) {
  let best = null;
  for (const p of players) {
    const value = p.val?.[key];
    if (!Number.isFinite(value)) continue;
    if (minMinutes > 0 && !(Number(p.val?.min) >= minMinutes)) continue;
    if (!best || value > best.value) best = {player: p, value};
  }
  return best;
}

// The four season highlight tiles for football. Basketball has no highlight row yet.
function pickHighlights(players, sport) {
  if (sport !== 'football') return [];
  // The pass floor is 900 minutes for a full season. Early in a season, nobody reaches 900, so the floor
  // drops to half the highest minutes in the dataset.
  const maxMinutes = Math.max(0, ...players.map(p => Number(p.val?.min) || 0));
  const passFloor = Math.min(PASS_MIN_MINUTES, maxMinutes / 2);
  const specs = [
    {key: 'goals', metric: 'g', label: 'Top scorer', tone: 'primary', min: 0},
    {key: 'assists', metric: 'a', label: 'Most assists', tone: 'secondary', min: 0},
    {key: 'minutes', metric: 'min', label: 'Most minutes', tone: 'accent', min: 0},
    {key: 'pass', metric: 'pc', label: 'Best pass accuracy', tone: 'tertiary', min: passFloor},
  ];
  const out = [];
  for (const spec of specs) {
    const leader = leaderOf(players, spec.metric, spec.min);
    if (leader) out.push({key: spec.key, label: spec.label, tone: spec.tone, value: leader.value, player: leader.player});
  }
  return out;
}

// Heat-cell alpha for the primary hue, from the value's share of the column maximum.
function heatAlpha(value, max) {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  const share = value / max;
  if (share >= 0.85) return 0.6;
  if (share >= 0.6) return 0.5;
  if (share >= 0.35) return 0.4;
  return 0.25;
}

// stroke-dasharray for a ring of radius 40 filled to a percentage.
function ringDash(percent) {
  const circumference = 2 * Math.PI * 40;
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  return `${(circumference * pct / 100).toFixed(1)} ${circumference.toFixed(1)}`;
}

const api = {leaderOf, pickHighlights, heatAlpha, ringDash};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else if (typeof window !== 'undefined') window.PlayerViews = api;
})();
```

- [ ] **Step 4: Run the helper tests to verify they pass**

Run: `node --test test/player-views.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Serve the module**

In `server/index.js`, directly after the `/view-state.js` route, add:

```js
    if (url.pathname === '/player-views.js') {
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'player-views.js'), 'utf8'), 'application/javascript; charset=utf-8');
    }
```

In `test/api.test.js`, add:

```js
test('serves the player view helpers as JavaScript and loads them on the page', () => withServer(seeded, async base => {
  const res = await fetch(`${base}/player-views.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  assert.match(await res.text(), /pickHighlights/);
  assert.match(await (await fetch(`${base}/`)).text(), /<script src="\/player-views\.js"><\/script>/);
}));
```

- [ ] **Step 6: Add the highlight section and the script tag**

In `public/index.html`, directly after the line `<script src="/view-state.js"></script>`, insert `<script src="/player-views.js"></script>`.

In `public/index.html`, directly after the opening `<section id="view-players">` line, insert:

```html
      <section id="highlights" class="highlights" aria-label="Season highlights" hidden></section>
```

- [ ] **Step 7: Add the render function and call it**

In `public/index.html`, directly before the comment line `/* ---- Teams view ---- */`, insert:

```js
/* ---- Highlights ---- */
function fmtHighlight(h){ return h.key === 'pass' ? h.value.toFixed(1) + '%' : fmtInt(h.value); }
function renderHighlights(){
  const el = $('#highlights');
  if (!el) return;
  const items = PlayerViews.pickHighlights(DATA[state.sport] || [], state.sport);
  el.hidden = !items.length;
  el.innerHTML = items.map(h =>
    `<div class="hl hl--${h.tone}"><small>${esc(h.label)}</small><b>${esc(fmtHighlight(h))}</b><span>${esc(h.player.name)}<br>${esc(h.player.team)}</span></div>`
  ).join('');
}
```

In `public/index.html`, inside `function renderPlayers(){`, make `renderHighlights();` the first statement of the function body.

- [ ] **Step 8: Append the highlight rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Season highlights (players) */
.highlights{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:20px}
.hl{border-radius:18px;padding:16px 18px;min-width:0;display:flex;flex-direction:column;gap:4px;color:var(--text-on-hue)}
.hl small{font-size:13px;font-weight:700;opacity:.8}
.hl b{font:800 40px/1.05 var(--display);font-variant-numeric:tabular-nums;letter-spacing:-0.02em}
.hl span{font-size:13px;font-weight:600}
.hl--primary{background:var(--primary)}
.hl--secondary{background:var(--secondary)}
.hl--tertiary{background:var(--tertiary)}
.hl--accent{background:var(--accent)}
@media (max-width:640px){.highlights{display:flex;overflow-x:auto;gap:10px}.hl{flex:0 0 150px}.hl b{font-size:26px}}
EOF
```

- [ ] **Step 9: Run the tests**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. Then check the Players view at 1280 px: four highlight tiles appear above the filters, with the values from the loaded dataset.

---

### Task 10: Grouped column header on the Players table

**Files:**
- Modify: `public/index.html` (the `const head = ...` statement inside `renderPlayers`)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `groupOf(s)` (returns `{id, label, cols, adv}`), `active`, `sortTh`.
- Produces: a two-row `<thead>`. The first row holds "Player" (five columns) and the active stat group label across the metric columns.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the players table has a grouped header row', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /<tr class="grp"><th colspan="5">Player<\/th><th colspan="\$\{active\.length\}">/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="grouped header row" test/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Change the header statement**

In `public/index.html`, inside `renderPlayers()`, replace the statement that starts `const head = \`<tr><th class="l">Compare</th>\`` (it spans three lines) with:

```js
  const head = `<tr class="grp"><th colspan="5">Player</th><th colspan="${active.length}">${esc(grp.label)}</th></tr>`
    + `<tr><th class="l">Compare</th>`
    + sortTh('name', 'Player', 'l') + sortTh('team', 'Team', 'l') + sortTh('pos', 'Pos', 'l') + sortTh('age', 'Age')
    + active.map(k => sortTh(k, mk[k].col)).join('') + `</tr>`;
```

- [ ] **Step 4: Append the header rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Grouped header row on the players table */
.grid-table thead tr.grp th{text-align:left;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text-2);border-bottom:1px solid var(--line-strong);padding:0 10px 6px}
EOF
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test --test-name-pattern="grouped header row" test/api.test.js`
Expected: PASS.

- [ ] **Step 6: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. Check at 1280 px: the group row reads "Player" over the first five columns and the active stat group name over the rest. Switch the stat group chip and confirm the group label changes.

---

### Task 11: Mobile player rows

**Files:**
- Modify: `public/index.html` (the final `$('#table').innerHTML = ...` statement in `renderPlayers`, and one helper)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `list`, `active`, `mk`, `valOf`, `fmtOrDash`, `displayPos`, `esc`, `state.compare`.
- Produces: `#table` holds the desktop table (`.desktop-table`) and a mobile list (`.player-list.mobile-list`). CSS shows one or the other at 640 px.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the players view renders a mobile row list next to the table', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /player-list mobile-list/);
  assert.match(text, /prow-m/);
  assert.match(text, /desktop-table/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="mobile row list" test/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Replace the table output in renderPlayers**

In `public/index.html`, inside `renderPlayers()`, find the statement that begins `$('#table').innerHTML = \`<div class="tableWrap"><table class="grid-table">` (the last statement of the function, one line) and replace it with:

```js
  const initialsOf = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const lead = active[0];
  const mobileRows = list.map(p => {
    const on = state.compare.includes(p.id);
    const off = !on && state.compare.length >= 3;
    const value = lead && mk[lead].roles.includes(p.pos) ? fmtOrDash(mk[lead], valOf(p, lead)) : '–';
    return `<div class="prow-m"><span class="av-m" aria-hidden="true">${esc(initialsOf(p.name))}</span>`
      + `<div class="prow-m-main"><button class="pname" type="button" data-open="${p.id}">${esc(p.name)}</button>`
      + `<div class="club">${esc(p.team)} · ${displayPos(p)}</div></div>`
      + `<div class="prow-m-val"><b>${value}</b><small>${lead ? esc(mk[lead].col) : ''}</small></div>`
      + `<input type="checkbox" data-cmp="${p.id}" aria-label="Compare ${esc(p.name)}"${on ? ' checked' : ''}${off ? ' disabled' : ''}></div>`;
  }).join('');
  $('#table').innerHTML = `<div class="tableWrap desktop-table"><table class="grid-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
    + `<div class="player-list mobile-list">${mobileRows}</div>`;
```

- [ ] **Step 4: Append the mobile list rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Players: mobile row list (640 px and below) */
.player-list{display:none}
@media (max-width:640px){
  .desktop-table{display:none}
  .player-list{display:block;background:var(--surface);border:1px solid var(--line);border-radius:16px;overflow:hidden}
  .prow-m{display:flex;align-items:center;gap:12px;min-height:66px;padding:10px 14px;border-bottom:1px solid var(--line)}
  .prow-m:last-child{border-bottom:0}
  .prow-m-main{flex:1;min-width:0;display:flex;flex-direction:column}
  .prow-m .pname{font-size:15px;text-align:left}
  .prow-m-val{text-align:right}
  .prow-m-val b{display:block;font:800 20px var(--mono)}
  .prow-m-val small{font-size:11px;color:var(--text-2)}
  .av-m{width:40px;height:40px;border-radius:50%;background:var(--oat);color:var(--text-on-hue);display:grid;place-items:center;font:800 13px var(--display);flex:0 0 40px}
}
EOF
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test --test-name-pattern="mobile row list" test/api.test.js`
Expected: PASS.

- [ ] **Step 6: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. At 390 px, the Players view shows the row list, with name, club and position, the first stat of the active group on the right, and a compare checkbox. Tapping a name opens the profile. At 1280 px, the table shows and the list is hidden.

---

### Task 12: Profile hero, stat tiles, and pass-accuracy ring

**Files:**
- Modify: `public/index.html` (the top of `renderProfile`)
- Modify: `public/styles/components.css` (append)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `p`, `s`, `mk`, `inCmp`, `full`, `tileKeys`, `seasonFor(s)`, `ROLE_NAME`, `SPORT_NAME`, `esc`, `PlayerViews.ringDash`.
- Produces: a `<section class="hero">`, four `.stat.stat--<tone>` tiles, and a `.ring-card` when a pass percentage exists. The percentile radar, metrics table, trend, form, and opponent card that follow are unchanged.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the player profile has a hero card, toned stat tiles and a pass ring', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /class="hero"/);
  assert.match(text, /tileTones = \['primary', 'secondary', 'tertiary', 'neutral'\]/);
  assert.match(text, /PlayerViews\.ringDash/);
  assert.match(text, /id="player-game-log"/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="hero card" test/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Replace the tile construction**

In `public/index.html`, inside `renderProfile()`, replace the statement that starts `const tiles = tileKeys.map(k =>` (three lines, ending `).join('');`) with:

```js
  const tileTones = ['primary', 'secondary', 'tertiary', 'neutral'];
  const tiles = tileKeys.map((k, i) =>
    `<div class="stat stat--${tileTones[i] || 'neutral'}"><small>${mk[k].label}</small><b>${mk[k].fmt(p.val[k])}</b></div>`
  ).join('');
  const initials = p.name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const passPct = s === 'football' ? p.val.pc : p.val.fgp;
  const passLabel = s === 'football' ? 'Pass accuracy' : 'Field-goal accuracy';
  const ring = Number.isFinite(passPct)
    ? `<section class="card ring-card"><svg class="ring" width="96" height="96" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="40" fill="none" stroke="var(--surface-2)" stroke-width="12"/><circle cx="50" cy="50" r="40" fill="none" stroke="var(--tertiary)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${PlayerViews.ringDash(passPct)}" transform="rotate(-90 50 50)"/></svg><div><h3>${passLabel}</h3><p class="big-val">${passPct.toFixed(1)}%</p><p class="note">Season figure from the loaded dataset.</p></div></section>`
    : '';
```

- [ ] **Step 4: Replace the head of the profile template**

In `public/index.html`, inside `renderProfile()`, replace everything from the line `  el.innerHTML = \`` through the line `    <div class="tiles">${tiles}</div>` (inclusive) with:

```js
  el.innerHTML = `
    <section class="hero">
      <div class="hero-top">
        <button class="btn" type="button" data-tab-go="players">← All players</button>
        <span class="pill">${esc(seasonFor(s))}</span>
      </div>
      <div class="hero-id">
        <span class="avatar" aria-hidden="true">${esc(initials)}</span>
        <div>
          <h2>${esc(p.name)}</h2>
          <div class="pills"><span class="pill">${esc(p.team)}</span><span class="pill">${ROLE_NAME[p.pos] || 'Position unknown'}</span>${p.age != null ? `<span class="pill">Age ${p.age}</span>` : ''}<span class="pill">${SPORT_NAME[s]}</span></div>
        </div>
      </div>
      <div class="rowbtns"><button class="btn${inCmp ? '' : ' primary'}" type="button" data-cmp="${p.id}"${full ? ' disabled' : ''}>${inCmp ? 'Remove from compare' : 'Add to compare'}</button></div>
    </section>
    <div class="tiles">${tiles}</div>
    ${ring}`;
```

Keep the `const formNote`, `summaryFormTitle`, and related statements that sit between the tile code and `el.innerHTML`. Only the template opening and its first lines change.

- [ ] **Step 5: Append the profile rules**

Run:

```bash
cat >> public/styles/components.css <<'EOF'

/* Player profile: hero, stat tiles, pass ring */
.hero{background:var(--hero);color:var(--hero-text);border-radius:18px;padding:18px;display:flex;flex-direction:column;gap:14px;margin-bottom:16px}
.hero-top{display:flex;justify-content:space-between;align-items:center;gap:10px}
.hero .btn{background:transparent;color:var(--hero-text);border-color:var(--line-strong)}
.hero-id{display:flex;align-items:center;gap:16px}
.hero h2{margin:0;font:800 36px/1 var(--display);letter-spacing:-0.02em}
.avatar{width:72px;height:72px;border-radius:50%;background:var(--primary);color:var(--text-on-hue);display:grid;place-items:center;font:800 22px var(--display);flex:0 0 72px}
.pills{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.pill{display:inline-block;border-radius:6px;padding:3px 9px;font:700 11px var(--mono);background:var(--surface);color:var(--text);border:1px solid var(--line-strong)}
.hero .pill{background:transparent;color:var(--hero-text);border-color:var(--line-strong)}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:16px}
.stat{border-radius:16px;padding:14px 16px;display:flex;flex-direction:column;gap:4px;color:var(--text-on-hue);min-width:0}
.stat small{font-size:12px;font-weight:700;opacity:.8}
.stat b{font:700 26px/1.1 var(--mono);font-variant-numeric:tabular-nums}
.stat--primary{background:var(--primary)}
.stat--secondary{background:var(--secondary)}
.stat--tertiary{background:var(--tertiary)}
.stat--neutral{background:var(--oat)}
.ring-card{flex-direction:row;align-items:center;gap:18px;margin-bottom:16px}
.ring-card h3{margin:0 0 4px}
.ring-card .big-val{font:800 28px var(--mono);margin:0}
@media (max-width:640px){.hero h2{font-size:28px}.hero-id{gap:12px}.avatar{width:56px;height:56px;flex-basis:56px;font-size:18px}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
EOF
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node --test --test-name-pattern="hero card" test/api.test.js`
Expected: PASS.

- [ ] **Step 7: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. If any test fails with an assertion about `class="tile"` or `class="phead"`, update that assertion in the same change to the new class, and say so in your report. Check at 1280 px and 390 px: the hero is the first block, the four tiles follow, and the ring shows the percentage.

---

### Task 13: Opponent splits with heat shading

**Files:**
- Modify: `public/index.html` (replace the whole `opponentCard` function)
- Test: `test/api.test.js`

**Interfaces:**
- Consumes: `MK`, `OPP_COLS`, `oppName`, `fmtOrDash`, `esc`, `PlayerViews.heatAlpha`.
- Produces: the same table and markup as before, with a `style="background:rgba(217,119,87,a)"` on numeric cells whose value is a share of the column maximum.

- [ ] **Step 1: Write the failing test**

In `test/api.test.js`, add:

```js
test('the opponent table shades cells with the heat helper', () => withServer(seeded, async base => {
  const text = await (await fetch(`${base}/`)).text();
  assert.match(text, /PlayerViews\.heatAlpha/);
  assert.match(text, /data-vsgo=/);
}));
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test --test-name-pattern="heat helper" test/api.test.js`
Expected: FAIL.

- [ ] **Step 3: Replace the function**

In `public/index.html`, replace the whole function `function opponentCard(p){ ... }` (from its first line to its closing brace, directly before `function renderProfile(){`) with:

```js
function opponentCard(p){
  const s = p.sport, mk = MK[s];
  const cols = (s === 'football' ? OPP_COLS.football[p.pos] : OPP_COLS.basketball).map(k => mk[k]);
  const ids = Object.keys(p.vs).filter(id => p.vs[id].min > 0);
  const colMax = cols.map(m => Math.max(0, ...ids.map(id => Number(p.vs[id].val[m.key]) || 0)));
  const cellsOf = (src, heat) => cols.map((m, i) => {
    if (!m.roles.includes(p.pos)) return '<td class="n"><span class="na">–</span></td>';
    const raw = src.val[m.key];
    const a = heat ? PlayerViews.heatAlpha(Number(raw), colMax[i]) : 0;
    const style = a ? ` style="background:rgba(217,119,87,${a})"` : '';
    return `<td class="n"${style}>${fmtOrDash(m, raw)}</td>`;
  }).join('');
  const rows = ids.map(id =>
    `<tr><th scope="row" class="l"><button class="pname" type="button" data-vsgo="${id}">${esc(oppName(id))}</button></th>`
    + cellsOf(p.vs[id], true) + `</tr>`).join('');
  const season = `<tr class="tot"><th scope="row" class="l">Season</th>${cellsOf(p, false)}</tr>`;
  return `
    <section class="card gap">
      <h3>Against each opponent</h3>
      <div class="tableWrap">
        <table class="grid-table">
          <thead><tr><th class="l">Opponent</th>${cols.map(m => `<th>${m.col}</th>`).join('')}</tr></thead>
          <tbody>${rows}${season}</tbody>
        </table>
      </div>
      <p class="note">Each row covers only the matches against that opponent. Shading runs from light to dark within each column. Select an opponent name to see every player against them in Players.</p>
    </section>`;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test --test-name-pattern="heat helper" test/api.test.js`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. Check a player profile with opponent splits (football and basketball) at 1280 px. Shading should appear on the largest value in each column and fade for smaller values. Zero values stay unshaded.

---

### Task 14: Phase 3 visual checkpoint

**Files:** none changed.

- [ ] **Step 1: Run the full suite**

Run: `npm test 2>&1 | grep -E "^ℹ (pass|fail) "`
Expected: `ℹ fail 0`. The count should be the pre-flight baseline plus every test added in Tasks 1 to 13 (count them and note the exact number in your report).

- [ ] **Step 2: Compare against the approved artboards**

Use the copy-of-database procedure from Task 3, Step 6. Check these five views, in light and dark, at 1280 px and at 390 px:

1. Players: highlights, grouped header, selected row edge.
2. Player profile: hero, four tiles, ring, opponent heat table.
3. Navigation at both sizes, including the More menu.
4. Search pill: click it and confirm Players opens with the search box focused.
5. Theme toggle: switch both ways and reload. The choice must persist.

Report differences from the C2 artboards. Do not fix anything in this task beyond small contrast or alignment issues, and list those fixes in your report.

---

## Deferred to later tasks

- Phase 3b: shooting card and goals-minus-xG bars (spec section 6.2). Needs a layout decision.
- Mobile opponent list. Task 13 keeps the opponent table, which scrolls inside its card on phones (spec section 6.2 asked for a list).
- Mobile filter row. The position and stat-group chips wrap on phones instead of scrolling sideways (spec section 6.1).
- W/D/L last-five chips for football. Needs football game results in the data.
- Phase 4: Teams, Leaders, Compare, History compare, Match Center, Predictions, Data health. Needs mockups first (spec section 6.3).
- Basketball highlight row (currently hidden).
- Splitting the page's inline JavaScript (spec section 9, phase 5).
