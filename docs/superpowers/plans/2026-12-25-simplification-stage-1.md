# Simplification Cuts, Stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove about 7,000 lines that no screen or schedule uses, and start measuring which screens are used so later cuts rest on evidence.

**Architecture:** Three small pull requests, each from a fresh `origin/main`. The first adds a temporary usage log. The other two only delete. Later stages change what the user sees, so they wait for the usage log and get their own plans.

**Tech Stack:** Node.js 22.13 or later, SQLite, classic browser scripts, the Node test runner. No new dependencies.

## Outcome (2026-12-25)

Stage 1 shipped with two changes from the plan below:

- **Settlement modules stay.** `server/football-settlement-cycle.js` holds the only code that grades football predictions again after a score correction. It was never connected, and three live predictions are still graded on old scores. Connect it instead of deleting it. `server/basketball/settlement.js` and `adapter.js` also stay until the owner decides, because review raised a P1 against deleting them. Task 2 therefore removed 23 server files and 11 test files, not 26 and 14. Do not run its block as written.
- **The usage log stores screen names only.** An earlier version also stored request paths.

## Governing invariant

**After Stage 1, every existing screen, scheduled job, stored record, and pick behaves as it did before.** Check each task against this, and check all three together at the end.

One deliberate exception: Task 1 changes the page's `referrer-policy` header from `no-referrer` to `same-origin`. The browser then tells the local server which screen made a request. It still sends no referrer to any other site.

## Global Constraints

- Never commit or push to `main`. Use a worktree from `origin/main`, because the main checkout has a conflicted file and unpushed commits.
- Every source file under `public`, `server`, `ml`, and `scripts` stays at or below 650 lines. `server/index.js` reaches exactly 650 after Task 1.
- Never export `PSL_DB` while tests run.
- No migrations, no dropped tables, no deleted rows. Empty tables stay.
- Basketball picks stay visible. The user decided this on 2026-12-25.
- Keep `football-sharp-benchmark.js`, `football-stacking-export.js`, `run-football-calibration-benchmark.js`, `report-worker.js`, `football-linking.js`, `football/coverage-audit.js`, `providers/basketball/index.js`, and the repair modules. A schedule, script, test, or registered experiment uses them, although no import from the app does.
- Loopkeeper, both CI jobs, and the deploy steps follow `AGENTS.md`.

## Evidence

All of this was rehearsed on commit `93bdf89` in a throwaway worktree. Nothing was pushed.

| State | Tests | Result | Server files the app loads |
|---|---|---|---|
| Untouched `main` | 1,819 | 0 failed, 1 skipped | 183 files, 36,866 lines |
| Orphan modules removed (Task 2) | 1,774 | 0 failed, 1 skipped | 183 files, 36,866 lines |
| Unreachable features removed (Task 3) | 1,758 | 0 failed, 1 skipped | 178 files, 35,795 lines |
| Usage log added (Task 1) | 1,760 | 0 failed, 1 skipped | 179 files, 35,844 lines |

The rehearsal applied Task 2, Task 3, then Task 1. The code blocks in this file were then replayed in plan order on a clean checkout. The result was identical, with 1,760 tests and 0 failed. The test count falls only because deleted modules take their own tests with them.

---

## Before you start: fix the football refresh path

This is not a simplification, but it is live and it matters more than any cut.

The Codex automation `football-flashscore-daily-refresh` runs in `/Users/olaniyi.oladokun/player-stat-app`. That checkout is 90 commits behind `main`. It therefore misses the 12 cups scheduled in #250, the shootout score fix in #246, and the season fix in #257. It can write inflated shootout scores back into the live database. The database also holds no football import for 2026-12-25.

- [ ] **Step 1: Get the user's yes.** This changes a scheduled job.
- [ ] **Step 2: Change the command in the Codex app** (not in the file, which carries a prompt checksum). Set the working folder to `/Users/olaniyi.oladokun/player-stat-run` and the command to:

```sh
PSL_DB=/Users/olaniyi.oladokun/player-stat-app/data/app.db npm run refresh-flashscore-football -- --days 3
```

- [ ] **Step 3: After the next run, confirm that the cups arrive.** Expect 46 competitions. The old checkout knows 34:

```sh
sqlite3 "file:/Users/olaniyi.oladokun/player-stat-app/data/app.db?mode=ro" "select substr(started_at,1,10), count(distinct competition_id) from football_import_runs group by 1 order by 1 desc limit 3"
```

---

### Task 1: Record which screens are used

Do this first, because Stage 2 needs 14 days of data.

**Files:**
- Create: `server/usage-log.js`
- Modify: `server/index.js` (the `request-body` import, `PAGE_HEADERS`, and the line after the method check in `createHandler`)
- Modify: `test/api.test.js:1445`
- Test: `test/usage-log.test.js`

**Interfaces:**
- Produces: `recordUsage(req, url, {env, now})` and `summarize(text)`, which returns `[{screen, days, hours}]`.
- It does nothing unless `PSL_USAGE_LOG` names a file. It counts only requests that a page on the same origin sends, so `curl` and scheduled jobs do not count.

- [ ] **Step 1: Create the worktree**

```sh
git -C /Users/olaniyi.oladokun/player-stat-app fetch origin main
git -C /Users/olaniyi.oladokun/player-stat-app worktree add -b feat/usage-log /tmp/psl-usage-log origin/main
cd /tmp/psl-usage-log && npm ci
```

- [ ] **Step 2: Write the failing test** in `test/usage-log.test.js`

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {recordUsage, summarize} = require('../server/usage-log');

const request = (referer, site = 'same-origin') => ({headers: {referer, 'sec-fetch-site': site}});
const url = pathname => new URL(pathname, 'http://localhost');

test('usage log keeps one line per screen and hour, without request paths or search text', t => {
  let text = '';
  t.mock.method(fs, 'appendFile', (file, line, done) => { assert.equal(file, 'usage.jsonl'); text += line; done(null); });
  const at = hour => ({env: {PSL_USAGE_LOG: 'usage.jsonl'}, now: new Date(`2026-12-25T${hour}:10:00.000Z`)});
  const strategy = request('http://localhost:3000/?view=insights&isec=strategy&q=secret%20name');
  recordUsage(strategy, url('/api/agents/strategy?season=2026/27'), at('10'));
  recordUsage(strategy, url('/api/agents/strategy?season=2026/27'), at('10'));
  recordUsage(strategy, url('/api/agents/strategy'), at('11'));
  recordUsage(request('http://localhost:3000/'), url('/api/players/abc-123/games'), at('11'));
  recordUsage(request('http://localhost:3000/'), url('/api/unknown/jane-doe'), at('11'));
  recordUsage(request('http://localhost:3000/'), url('/api/ticket-plan'), at('11'));
  recordUsage(request(undefined, 'none'), url('/api/agents/chat'), at('11'));
  recordUsage(strategy, url('/app/core.js'), at('11'));
  assert.equal(text.trim().split('\n').length, 4);
  assert.doesNotMatch(text, /secret|abc-123|jane-doe/);
  assert.deepEqual(summarize(text), [
    {screen: 'insights/strategy', days: 1, hours: 2},
    {screen: '/api/ticket-plan', days: 1, hours: 1},
    {screen: 'home', days: 1, hours: 1},
  ]);
});

test('usage log does nothing when PSL_USAGE_LOG is not set', t => {
  const append = t.mock.method(fs, 'appendFile', () => {});
  recordUsage(request('http://localhost:3000/?view=today'), url('/api/slate'), {env: {}});
  assert.equal(append.mock.callCount(), 0);
});

test('usage log reports a failed write once an hour and tries the row again', t => {
  let fail = true;
  const append = t.mock.method(fs, 'appendFile', (file, line, done) => done(fail ? new Error('no such directory') : null));
  const warn = t.mock.method(console, 'error', () => {});
  const today = request('http://localhost:3000/?view=today');
  const options = {env: {PSL_USAGE_LOG: 'missing/usage.jsonl'}, now: new Date('2026-12-26T09:00:00.000Z')};
  recordUsage(today, url('/api/slate'), options);
  recordUsage(today, url('/api/slate'), options);
  assert.equal(append.mock.callCount(), 2);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /missing\/usage\.jsonl: no such directory/);
  fail = false;
  recordUsage(today, url('/api/slate'), options);
  recordUsage(today, url('/api/slate'), options);
  assert.equal(append.mock.callCount(), 3);
});
```

- [ ] **Step 3: Run it.** `node --test test/usage-log.test.js`. Expected: FAIL with `Cannot find module '../server/usage-log'`.

- [ ] **Step 4: Create `server/usage-log.js`**

```js
'use strict';

const fs = require('node:fs');

// Temporary: records which screens the browser opens, so unused ones can be removed on evidence.
// One line per screen and hour. It is off unless PSL_USAGE_LOG names a file.
const PARAMS = ['view', 'psec', 'isec', 'ssec'];
const SAFE = /^[a-z0-9-]{1,40}$/i;
// Features that share a screen with others, so the screen name alone does not show their use.
const FEATURES = new Set(['/api/ticket-plan', '/api/ticket-export', '/api/slip-xray', '/api/agents/chat']);
const seen = new Set();
let seenHour = null;
let warnedHour = null;

function screenFrom(referer) {
  let params;
  try { params = new URL(referer).searchParams; } catch { return 'unknown'; }
  return PARAMS.map(name => params.get(name)).filter(value => value && SAFE.test(value)).join('/') || 'home';
}

function write(file, hour, screen) {
  const row = JSON.stringify({hour, screen});
  if (seen.has(row)) return;
  seen.add(row);
  fs.appendFile(file, `${row}\n`, error => {
    if (!error) return;
    // Forget the row so the next request tries again, and warn once an hour instead of on every request.
    seen.delete(row);
    if (warnedHour !== hour) console.error(`Usage log not written to ${file}: ${error.message}`);
    warnedHour = hour;
  });
}

function recordUsage(req, url, {env = process.env, now = new Date()} = {}) {
  const file = env.PSL_USAGE_LOG;
  if (!file || !url.pathname.startsWith('/api/') || req.headers['sec-fetch-site'] !== 'same-origin') return;
  const hour = now.toISOString().slice(0, 13);
  if (hour !== seenHour) { seen.clear(); seenHour = hour; }
  write(file, hour, screenFrom(req.headers.referer));
  if (FEATURES.has(url.pathname)) write(file, hour, url.pathname);
}

function summarize(text) {
  const screens = new Map();
  for (const line of text.split('\n').filter(Boolean)) {
    const {hour, screen} = JSON.parse(line);
    const entry = screens.get(screen) || {days: new Set(), hours: new Set()};
    entry.days.add(hour.slice(0, 10));
    entry.hours.add(hour);
    screens.set(screen, entry);
  }
  return [...screens].map(([screen, {days, hours}]) => ({screen, days: days.size, hours: hours.size}))
    .sort((a, b) => b.days - a.days || b.hours - a.hours || a.screen.localeCompare(b.screen));
}

if (require.main === module) console.table(summarize(fs.readFileSync(process.argv[2], 'utf8')));

module.exports = {recordUsage, summarize};
```

- [ ] **Step 5: Connect it**

```bash id=task1
python3 -I - <<'PY'
def sub(f,pairs):
    t=open(f).read()
    for a,b in pairs:
        assert t.count(a)==1,(f,a,t.count(a)); t=t.replace(a,b)
    open(f,'w').write(t)
sub('server/index.js',[
("const {readJsonBody} = require('./request-body');\n","const {readJsonBody} = require('./request-body'); const {recordUsage} = require('./usage-log');\n"),
("&& !allowedPost) return send(res, 405, {error: 'method not allowed'});\n","&& !allowedPost) return send(res, 405, {error: 'method not allowed'});\n      recordUsage(req, url, {env});\n"),
("'referrer-policy': 'no-referrer'","'referrer-policy': 'same-origin'"),
])
sub('test/api.test.js',[("response.headers.get('referrer-policy'), 'no-referrer'","response.headers.get('referrer-policy'), 'same-origin'")])
PY
```

- [ ] **Step 6: Verify.** `npm run architecture:check && npm test`. Expected: PASS, 0 failed.
- [ ] **Step 7: Commit, review, open the pull request, merge, and deploy** as `AGENTS.md` describes. Message: `feat: record which screens are used`.
- [ ] **Step 8: Turn it on.** With the user's yes, add this line to the live `.env`, then restart the server:

```sh
PSL_USAGE_LOG=/Users/olaniyi.oladokun/Library/Logs/player-stat/usage.jsonl
```

Read the result at any time with `node server/usage-log.js ~/Library/Logs/player-stat/usage.jsonl`. An open tab refreshes the watchlist by itself, so judge a screen by **days**, not hours. Agents that open the live app in a browser also count.

---

### Task 2: Delete modules that only tests load

No import, command, schedule, script, or document outside the workstream log reaches these. They total 26 server files. `basketball/settlement.js` is finished code that was never connected. The database holds no non-NBA selections for it to settle.

**Files:**
- Delete: 26 server files and 14 test files, as listed in Step 2
- Modify: `test/basketball-markets.test.js`, `test/basketball-p1-competitions.test.js`, `docs/workstreams/basketball-progress.md`, `docs/roadmap.md`

**Interfaces:** Consumes and produces nothing.

- [ ] **Step 1: Create the worktree**

```sh
git -C /Users/olaniyi.oladokun/player-stat-app fetch origin main
git -C /Users/olaniyi.oladokun/player-stat-app worktree add -b refactor/remove-orphan-modules /tmp/psl-orphans origin/main
cd /tmp/psl-orphans && npm ci
```

- [ ] **Step 2: Delete and trim.** Run this whole block. An assertion stops it if `main` has moved.

```bash id=task2
git rm -q server/agent-variant-eval.js server/nba-benchmarks.js server/basketball-stats.js \
  server/football-settlement-cycle.js server/automation-scheduler.js server/market-consensus.js \
  server/nba-minutes-distribution.js server/nba-opportunity-model.js server/nba-probability-calibration.js \
  server/basketball/adapter.js server/basketball/calibration.js server/basketball/replay.js server/basketball/settlement.js \
  server/providers/basketball/discovery.js server/providers/basketball/p1-onboarding.js
git rm -q -r server/agents/basketball server/contracts
git rm -q test/agent-variant-eval.test.js test/nba-benchmarks.test.js test/basketball-agents.test.js \
  test/football-settlement-cycle.test.js test/automation-scheduler.test.js test/market-consensus.test.js \
  test/nba-minutes-distribution.test.js test/nba-opportunity-model.test.js test/nba-probability-calibration.test.js \
  test/basketball-p2-discovery.test.js test/basketball-period-settlement.test.js \
  test/euroleague-prediction-settlement.test.js test/euroleague-replay-calibration.test.js test/shared-contracts.test.js
python3 -I - <<'PY'
import re
def sub(f,pairs):
    t=open(f).read()
    for a,b in pairs:
        assert t.count(a)==1,(f,a,t.count(a)); t=t.replace(a,b)
    open(f,'w').write(t)
f='test/basketball-markets.test.js'
t=open(f).read()
t=t.replace("const {deriveBasketballStats} = require('../server/basketball-stats');\n",'')
t=t[:t.index("\ntest('derived basketball markets are calculated")]
open(f,'w').write(t)
sub('test/basketball-p1-competitions.test.js',[
("const {runBasketballReplay} = require('../server/basketball/replay');\n",''),
("const {\n  assessBasketballCompetitionReadiness,\n  listP1BasketballReadiness,\n} = require('../server/providers/basketball/p1-onboarding');\n",''),
("import, predict, project team markets, replay, and report readiness","import, predict, and project team markets"),
("""
      const readiness = assessBasketballCompetitionReadiness(db, {league: comp.league, season});
      assert.equal(readiness.readiness, 'ready');
      assert.equal(readiness.gamesByStatus.final, 4);
      assert.equal(readiness.gamesByStatus.scheduled, 1);

      const replay = runBasketballReplay(db, {league: comp.league, season, before: now});
      assert.equal(replay.competitionId, comp.id);
""",''),
("""
    const summary = listP1BasketballReadiness(db);
    assert.equal(summary.length, 15);
""",''),
])
PY
```

- [ ] **Step 3: Prove that nothing still points at them.** Expected: matches only in `docs/workstreams/basketball-progress.md`.

```sh
git grep -nE "agent-variant-eval|nba-benchmarks|basketball-stats|settlement-cycle|automation-scheduler|market-consensus|nba-minutes-distribution|nba-opportunity-model|nba-probability-calibration|basketball/(adapter|calibration|replay|settlement)|basketball/discovery|p1-onboarding|agents/basketball/|server/contracts" -- ':!docs/superpowers'
```

- [ ] **Step 4: Update the two documents.** In `docs/workstreams/basketball-progress.md`, change the status of B06, B07, B08, and B11 to `Removed, never connected`, and note in B09 that `p1-onboarding.js` is gone. In `docs/roadmap.md`, add this line under the title:

```markdown
Phases 2 to 5 are on hold. The current NBA forecast is less accurate than the bookmaker's price, so work on lines, consensus, strategies, and parlays waits until a forecast beats that price on games it has not seen.
```

- [ ] **Step 5: Verify.** `npm run architecture:check && npm test`. Expected: PASS, 0 failed.
- [ ] **Step 6: Commit, review, open the pull request, merge.** Message: `refactor: remove modules that only tests load`. Nothing that runs has changed, so this needs no deploy of its own.

---

### Task 3: Delete features that no screen opens

These answer requests that no page sends: the alternate line ladder, the basketball game specialist, the market intelligence agent, and the basketball expansion bundle. Their own progress document calls the bundle "Wired, not surfaced".

**Files:**
- Delete: 6 server files, `public/app/basketball/` (4 files), and 4 test files
- Modify: `server/index.js`, `server/agent-insights-route.js`, `server/run-agents.js`, `server/agents/sport-adapters.js`, `package.json`, `public/app/module-loader.js`, `test/module-loader.test.js`, `test/run-agents.test.js`, `docs/pick-market-check.md`, `docs/workstreams/basketball-progress.md`

**Interfaces:** Removes `/api/agents/alternate-lines`, `/api/agents/basketball-games`, `/api/agents/basketball-games/backtest`, `npm run agents:market`, and `--agent market`. A manual `--agent all` run also stops including it. Keeps `prediction-robustness.js`, because the ticket planner and football slips use it. Stored `market-intelligence` runs stay readable.

- [ ] **Step 1: Create the worktree** after Task 2 merges

```sh
git -C /Users/olaniyi.oladokun/player-stat-app fetch origin main
git -C /Users/olaniyi.oladokun/player-stat-app worktree add -b refactor/remove-unreachable-features /tmp/psl-unreachable origin/main
cd /tmp/psl-unreachable && npm ci
```

- [ ] **Step 2: Delete and disconnect.** Run this whole block.

```bash id=task3
git rm -q server/alternate-lines.js server/alternate-lines-route.js server/agents/basketball-game-route.js \
  server/agents/basketball-game-specialist.js server/agents/basketball-game-model.js server/agents/market-intelligence.js
git rm -q -r public/app/basketball
git rm -q test/alternate-lines.test.js test/basketball-game-specialist.test.js test/agent-market-intelligence.test.js test/basketball-ui.test.js
python3 -I - <<'PY'
def sub(f,pairs):
    t=open(f).read()
    for a,b in pairs:
        assert t.count(a)==1,(f,a,t.count(a)); t=t.replace(a,b)
    open(f,'w').write(t)
sub('server/index.js',[
(", 'basketball/workload-card.js', 'basketball/competition-profile.js', 'basketball/rotation-predictions.js', 'basketball/index.js']","]"),
(", '/api/agents/basketball-games', '/api/agents/alternate-lines']","]"),
(" || url.pathname === '/api/agents/basketball-games' || url.pathname === '/api/agents/basketball-games/backtest' || url.pathname === '/api/agents/alternate-lines'",""),
])
sub('server/agent-insights-route.js',[
("const {handleBasketballGameRequest} = require('./agents/basketball-game-route');\n",""),
("const {handleAlternateLinesRequest} = require('./alternate-lines-route');\n",""),
("""  if (url.pathname === '/api/agents/basketball-games' || url.pathname === '/api/agents/basketball-games/backtest') {
    return handleBasketballGameRequest({db, url, req, readJsonBody, send});
  }
  if (url.pathname === '/api/agents/alternate-lines') {
    return handleAlternateLinesRequest({db, url, req, readJsonBody, send});
  }
""",""),
])
sub('server/run-agents.js',[
("const {runMarketIntelligenceAgent} = require('./agents/market-intelligence');\n",""),
("'postgame', 'market', 'head'","'postgame', 'head'"),
("  if (name === 'market') return runMarketIntelligenceAgent(db, {sport: normalizedSport, competition: adapter.competition, season, gameId, now, horizonHours});\n",""),
])
sub('server/agents/sport-adapters.js',[("'postgame', 'market', 'head'","'postgame', 'head'")])
sub('package.json',[('    "agents:market": "node --disable-warning=ExperimentalWarning server/agents/market-intelligence.js",\n','')])
sub('public/app/module-loader.js',[
("    // On-demand basketball expansion components (served via APP_MODULES; loaded via loadAppModule('basketball')).\n    basketball: Object.freeze(['/app/basketball/workload-card.js', '/app/basketball/competition-profile.js', '/app/basketball/rotation-predictions.js', '/app/basketball/index.js']),\n",""),
("    basketball: 'basketball',\n",""),
("""          .then(() => {
            if (name === 'basketball' && root && root.PSLBasketballUI && typeof root.PSLBasketballUI.registerBasketballUi === 'function') {
              root.PSLBasketballUI.registerBasketballUi(root.PSLSportUiRegistry || {});
            }
            return name;
          }),
""","          .then(() => name),\n"),
])
sub('test/module-loader.test.js',[
(", 'insights', 'basketball']",", 'insights']"),
(", performance: 'performance', basketball: 'basketball',",", performance: 'performance',"),
("  assert.deepEqual(MODULES.basketball, ['/app/basketball/workload-card.js', '/app/basketball/competition-profile.js', '/app/basketball/rotation-predictions.js', '/app/basketball/index.js']);\n",""),
])
sub('test/run-agents.test.js',[("  assert.equal(parseArgs(['--agent', 'market', '--hours', '2']).agent, 'market');","  assert.equal(parseArgs(['--agent', 'critic', '--hours', '2']).agent, 'critic');\n  assert.throws(() => parseArgs(['--agent', 'market']), /agent must be one of/);")])
sub('docs/pick-market-check.md',[("""The market check doesn't cover the specialist pages or
`/api/agents/alternate-lines`. Those surfaces keep their own decision rules.
""","""The market check doesn't cover the specialist pages. They keep their own decision
rules.
""")])
PY
```

- [ ] **Step 3: Update the progress document.** Change the status of B10 to `Removed, never surfaced`.
- [ ] **Step 4: Prove that nothing still calls them.** Expected: no output.

```sh
git grep -nE "alternate-lines|basketball-games|agents:market|PSLBasketballUI|PSLSportUiRegistry" -- server public test package.json README.md
```

- [ ] **Step 5: Verify.** `npm run architecture:check && npm test`. Expected: PASS, 0 failed.
- [ ] **Step 6: Check the app** on a copy of the database, never the live file. Open Today, Predictions, Specialists (3PM, PF, Points), Research, Performance, and a match page, on desktop and phone widths, light and dark. Expect no console errors.
- [ ] **Step 7: Commit, review, open the pull request, merge, and deploy.** Message: `refactor: remove features that no screen opens`. Then check that `http://localhost:3000` answers.

---

### Task 4: Housekeeping

Each step deletes something, so each needs its own yes from the user.

- [ ] **Step 1: Clear records of the two worktrees whose folders are gone.** This keeps their branches. `feat/sportybet-basketball-fixtures` never had a pull request.

```sh
git -C /Users/olaniyi.oladokun/player-stat-app worktree prune --dry-run -v
git -C /Users/olaniyi.oladokun/player-stat-app worktree prune -v
```

- [ ] **Step 2: Rescue the main checkout before anything else touches it.** It holds nine commits that exist nowhere else (`server/import-nba-player-props.js`) and one conflicted file. Ask the user whether to push them as a branch or drop them.
- [ ] **Step 3: Remove finished worktrees.** Candidates, all with merged pull requests and no local edits: `multisport-briefing`, `multisport-insights`, `multisport-ui`, and `player-stat-migration` under `~/.codex/worktrees/`. Leave `shared-automation`, which has two edited files. Leave `player-stat-run`, which is the live server. Ask before removing `player-stat-basketball`, `player-stat-football`, `player-stat-ui`, or any `.claude/worktrees` folder, because another session may use them.
- [ ] **Step 4: Delete merged remote branches.** Of 160 branches on GitHub, 151 point exactly at the commit that was merged, so they hold nothing extra. Keep `main` and the other eight, which moved after their merge or never merged. This prints the safe ones without deleting:

```sh
gh pr list --state merged --limit 1000 --json headRefName,headRefOid --jq '.[] | "\(.headRefName) \(.headRefOid)"' | sort > /tmp/psl-merged.txt
git ls-remote --heads origin | awk '{sub("refs/heads/","",$2); print $2" "$1}' | sort | comm -12 - /tmp/psl-merged.txt | cut -d' ' -f1 | grep -vx main
```

Show the list to the user. After a yes, pass those names to `git push origin --delete`.
- [ ] **Step 5: Trim database backups.** `data/backups` holds three full copies from 2026-12-25 (06:43, 06:54, and 07:07), 13 GB in total. Keep the 07:07 copy. Copies made as clones share disk space, so deleting two may free less than 9 GB.

---

## Later stages

Each stage gets its own plan when its gate opens. Line counts are server code only.

| Stage | Cut | Evidence today | Gate |
|---|---|---|---|
| 2 | Analyst chat, Strategy, daily briefing, model improvement, ticket analysis (2,188 lines, plus the two tabs) | Briefing, model improvement, and ticket analysis have no screen. They survive because the Analyst chat imports them | Usage log shows Analyst and Strategy open on 2 days or fewer in 14, or the user says cut |
| 3 | Prediction analyst and critic (355 lines), and their views | Analyst picks return -9.8% against -9.9% for all picks. The critic has approved 1 settled pick. Its rejections were right 48% of the time | User's yes. Keep the integrity check, because it stops the specialists when data is bad. Keep the head run ID, because the Stake job files its shortlist under it |
| 4 | Move 3PM and PF onto the engine that the other six specialists share | The six already share one engine. Only 3PM and PF have their own | A replay shows the shared engine is at least as accurate for both |
| 5 | Ticket planner, slip export, streaks, and extra prediction tabs | None yet | Usage log |

Keep the playing-minutes agent. It cuts the average minutes error from 6.19 to 5.98.

## Rollback

Stage 1 changes no data. To undo a task, revert its pull request and deploy again. To stop the usage log, remove `PSL_USAGE_LOG` from `.env` and restart. Deleted backups and branches in Task 4 cannot be restored this way.

## Final check

- [ ] No pick, settlement, import, or schedule changed.
- [ ] With `PSL_USAGE_LOG` unset, no usage file is written.
- [ ] Every screen in Task 3 Step 6 opens without a console error.
- [ ] The daily NBA import and the market capture both ran after the last deploy.
- [ ] Delete `server/usage-log.js` and its test when Stage 5 is decided.
