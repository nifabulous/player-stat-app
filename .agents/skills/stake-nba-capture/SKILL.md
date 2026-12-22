---
name: stake-nba-capture
description: >-
  Capture full pre-tipoff NBA odds from Stake.com (Markets -> All tab and Same
  Game Multi player/team/match prop panels) using the built-in browser agent,
  cross-check against the scheduled NBA slate in data/app.db, and save the
  nightly snapshot under data/exports/.
---

# Stake NBA Pre-Tipoff Odds Capture

Use this skill when the user wants to capture tonight's NBA odds and player props from `stake.com` and save them in `/Users/olaniyi.oladokun/player-stat-app/data/exports/`.

## Safety Rules

- Read-only inspection only: never place bets, add selections to a bet slip, log in, or attempt to solve or bypass CAPTCHAs/bot checks.
- If `stake.com` triggers a browser access prompt (`execute_url`), stop and tell the user clearly to allow it (in **Settings > Browser > Browser Subagent > Browser Actuation Rules** or via the interactive prompt).
- Keep all captures inside local untracked export storage (`data/exports/`); never commit captured data directories to Git.

## Workflow

### 1. Cross-Check Tonight's Scheduled NBA Slate

Query `/Users/olaniyi.oladokun/player-stat-app/data/app.db` (read-only) to confirm the full list of scheduled NBA games and their UTC tipoff times:

```sh
node --disable-warning=ExperimentalWarning -e "
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('./data/app.db', { readOnly: true });
const now = new Date();
const start = now.toISOString();
const end = new Date(now.getTime() + 18 * 3600 * 1000).toISOString();
const games = db.prepare(\`
  SELECT g.id, g.scheduled_at, ht.name AS home, at.name AS away, g.status
  FROM games g
  JOIN canonical_teams ht ON ht.id = g.home_team_id
  JOIN canonical_teams at ON at.id = g.away_team_id
  WHERE g.sport = 'basketball'
    AND g.league = 'NBA'
    AND g.selected_source = 'espn-schedule'
    AND g.scheduled_at >= ? AND g.scheduled_at <= ?
  ORDER BY g.scheduled_at ASC
\`).all(start, end);
console.log(JSON.stringify(games, null, 2));
"
```

Note the exact count of matchups so you can flag any game that Stake has not posted yet.

### 2. Delegate Capture to the `browser` Subagent

Invoke the `browser` subagent (`Model: "flash"`) against `https://stake.com/sports/basketball/usa/nba`.

For **each** NBA matchup on tonight's slate:
1. Open the game page.
2. Under **Markets → All**:
   - Expand any collapsed market sections (such as `Point Range → Load More` when present).
   - Capture: Winner (Incl. OT), Handicap (Incl. OT), Total (Incl. OT), Team Totals, Halftime/Fulltime (note default dropdown), Winning Margin, Overtime, Winner & Total / Handicap & Total / 1x2 & Total / 1H & 1Q combos, 1st Half lines, 2nd Half & Specials, 1st Quarter / Quarter lines & Margins / Odd-Even / Specials / Max Consecutive Pts, Total O-E-U, Odd/Even (OT), Point Range, Last Point, and Race To.
3. Under **Same Game Multi (SGM)**:
   - Capture Match markets (`Winner`, `Handicap`, `Total`, `Assists`, `Steals`, `Turnovers`, `Blocks`, `Threes`) and both teams' Team markets (`Steals`, `Blocks`, `Threes`).
   - Expand **every** player props panel one by one for both teams and capture all lines and decimal odds (`Pts`, `Reb`, `3PM`, `Stl`, `Blk`, `TO`, `P+R`, `P+A`, `PRA`, `A+R`, `S+B`, `Ast`, `1Q Pts`, `1Q Ast`, `1Q Reb`, `PF`).
   - Mark any suspended side as `S`.
4. To avoid host message truncation on large slates (8–15 games), ask the browser subagent to return **at most 4–5 games per reply** (keeping each reply under 25,000 bytes), and request the remaining batches via `send_message` using its existing `conversationId`.

### 3. Save & Report

1. Write the combined Markdown capture to:
   `/Users/olaniyi.oladokun/player-stat-app/data/exports/stake-nba-YYYY-MM-DD.md`
   (using the UTC slate date, e.g., `2026-12-22`).
2. Cross-check the captured game headings against Step 1's `espn-schedule` slate.
3. Present a concise summary table to the user:
   - Link to the saved export file
   - Matchup, Winner (OT), main Total (O/U), and SGM player counts per team
   - Any missing games (not yet posted on Stake), suspended sides (`S`), or omitted sub-panels
   - Note that no bets were placed and nothing was added to the bet slip
