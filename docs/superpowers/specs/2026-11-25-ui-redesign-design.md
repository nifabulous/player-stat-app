# Player Stat Lab UI redesign: design spec

Date: 2026-11-25
Status: Approved (C2 direction, and the spec with the defaults below, 2026-11-25). Implementation plan for phases 1 to 3: docs/superpowers/plans/2026-11-25-ui-redesign-phases-1-3.md.
Design reference: "Player Stat Lab UI directions" canvas (C2 rows: Players and Profile, light and dark, desktop and mobile).

## 1. Goal

Replace the current look of Player Stat Lab with the approved C2 design, in light and dark mode, on desktop and mobile. Keep every feature, data source and URL that works today.

Success means:

- The Players and Player profile screens match the approved C2 mockups.
- All nine existing views use the same colour roles, type scale, spacing and components.
- Light and dark mode are both complete. Neither mode is an afterthought.
- Mobile (390 px wide) has a bottom tab bar and list-style player rows.
- `npm test` passes after every phase.

## 2. Non-goals

- No new features, data fields, API routes or database changes.
- No change to the URL view-state format (see section 8).
- No charting library. Bars, rings and heat cells stay as CSS and inline SVG.
- No player photos. Avatars use initials on a position colour.
- No rewrite of the JavaScript in `public/index.html`. Splitting it is a later, separate task.

## 3. Approved design direction (C2)

Summary of what was approved:

- Solid colour highlight tiles with slate text. Multiple hues on one screen.
- Light: ivory page `#FAF9F5`, white cards, slate text.
- Dark: slate page `#141413`, charcoal cards `#1F1E1D`, white text, a warm charcoal hero card on the profile.
- Mixed in from the "Pro terminal" direction: monospace figures, grouped column headers (Player, Time, Attack, Passing), a ⌘K search pill in the header, heat-shaded opponent splits, and an accent edge on the selected row.
- Mobile: five-item bottom tab bar (Players, Teams, Compare, Predictions, More). Player list becomes rows. The opponent table becomes a list.

## 4. Design tokens

All colour, type and spacing values are CSS custom properties on `:root`. Dark values sit under `:root[data-theme="dark"]` and under `@media (prefers-color-scheme: dark)` guarded by `:root:not([data-theme="light"])`, the same pattern the current file uses.

### 4.1 Surfaces and text

| Token | Light | Dark | Use |
|---|---|---|---|
| `--page` | `#FAF9F5` | `#141413` | Page background |
| `--surface` | `#FFFFFF` | `#1F1E1D` | Cards, table panels, bottom tab bar |
| `--surface-2` | `#F0EEE6` | `#262624` | Pill tracks, tags, inner tiles, hover |
| `--row-sel` | `#F5F4ED` | `#262624` | Selected table row |
| `--line` | `#E8E6DC` | `#30302E` | Card and row borders |
| `--line-strong` | `#DEDCD1` | `#3D3D3A` | Input borders, active outlines |
| `--text` | `#141413` | `#FFFFFF` | Primary text and numbers |
| `--text-2` | `#5E5D59` | `#A8A8A8` | Secondary text, labels, table headers |
| `--hero` | `#141413` | `#262624` | Profile hero card (dark uses a charcoal card, not white) |
| `--hero-text` | `#FFFFFF` | `#FFFFFF` | Text on the hero card |

Light page is ivory, not pure white, to follow the brand file. Cards are white on ivory.

### 4.2 Colour roles (hues)

The same hex values are used in both modes.

| Role | Token | Hex | Used for | Never used for |
|---|---|---|---|---|
| Primary | `--primary` | `#D97757` (clay) | Active sport and nav marks, the lead stat, goal emphasis, selected-row edge, FW avatars, heat ramp, focus ring | Body text |
| Secondary | `--secondary` | `#6A9BCC` (sky) | Second data series (expected xG, assists), MF avatars, Compare series 2 | Body text |
| Tertiary | `--tertiary` | `#788C5D` (olive) | Good outcomes: W result, pass accuracy, above-expected, DF avatars | Body text |
| Accent | `--accent` | `#C46686` (fig) | Losses (L), below expected, spotlight tiles. Use sparingly: at most one fig tile per screen | Body text |
| Neutral fill | `--oat` / `--cactus` | `#E3DACC` / `#BCD1CA` | Draw results (D), GK avatars, neutral data tiles (shooting) | Body text |

Rules:

1. Hues are fills, marks and graphics. They are never text colours. Coloured text (status words, coloured numbers) uses the text variants below.

Text variants, added after plan review (each passes 4.5:1 on every surface in its mode):

| Token | Light | Dark | Replaces |
|---|---|---|---|
| `--primary-text` | `#A4482B` | `#E38A6A` | Primary hue used as text |
| `--tertiary-text` | `#4F6234` | `#B4C78F` | Tertiary hue used as text (good status, actual values) |
| `--accent-text` | `#953A5E` | `#EC9FBB` | Accent hue used as text (bad status, negative errors) |
2. Text on any hue fill is `--text-on-hue`, which is `#141413` in both modes.
3. Each highlight tile in a row uses a different hue where possible. No hue repeats within one highlight row.
4. Colour never carries meaning alone. Results also carry the letter W/D/L, and position colours also carry the position code.

Contrast (WCAG 2.x, computed; to be measured in QA):

- Slate on clay 5.9:1, on sky 6.3:1, on olive 5.0:1, on fig 4.9:1, on oat and cactus above 7:1.
- `--text-2` on `--surface`: 6.6:1 (light) and 6.9:1 (dark).
- Clay, sky, olive and fig as text on white fall below 4.5:1, which is why rule 1 exists.

### 4.3 Heat ramp

Heat shading ranks values within one column. A column is every value that can be compared, for example the opponents on a player profile, all teams in Teams, or the visible players in one History season. Three bands:

| Band | Position in the column | Token | Fill (both modes) | Text |
|---|---|---|---|---|
| Top third | highest third of ranks | `--heat-high` | `#4F6234` dark green (`--tertiary-text`) | `--heat-high-text` `#FFFFFF` |
| Middle third | middle third of ranks | `--heat-mid` | `#788C5D` green (`--tertiary`) | `--text-on-hue` `#141413` |
| Bottom third | lowest third of ranks | `--heat-low` | `#C9D1BE` lite green | `--heat-low-text` `#141413` |

Bands show rank, not the size of the gap. Two values that are close can fall in different bands, so the key says "top third" and not "highest". Missing values get no band. A column with fewer than two values is not shaded.

Lower-is-better stats (turnovers, fouls, cards, offsides) are not shaded. Games played is not shaded. Every shaded table has a key. The Predictions confidence column does not use rank bands, because its values sit in a narrow range and rank bands would make small differences look large. It uses fixed bands instead, graded on the rounded percent shown: under 60% neutral, 60s lite green, 70s green, 80% and above dark green.

### 4.4 Typography

- Display and UI: Plus Jakarta Sans, weights 400, 600, 700, 800.
- Numbers: JetBrains Mono, weights 400, 500, 700, with `font-variant-numeric: tabular-nums` on every numeric cell.
- Scale (px): 11, 12, 13, 14, 15, 17, 22, 26, 28, 36, 38, 40, 44, 50. No other sizes.
- Page titles use 36 to 38 px. Names on profile use 28 to 36 px.
- Stat values use 22 to 26 px in dense tables and mobile KPIs, 40 px in highlight tiles, and 44 to 50 px in profile tiles.

This replaces the current Barlow Condensed and Barlow pair. See open question 3.

### 4.5 Spacing, radius, borders

- Spacing steps (px): 4, 8, 10, 12, 14, 16, 18, 20, 24, 40. Page gutter 40 desktop, 20 mobile.
- Radius: 6 (tags), 12 (inner tiles), 16 (mobile cards), 18 (desktop cards), 999 (pills and chips).
- Borders: 1 px `--line`. Selected row: 4 px inset edge in `--primary`.
- No gradients. No drop shadows. Elevation is border only.

### 4.6 Focus and motion

- Focus ring: 2 px `--primary` outline, 2 px offset, on every interactive element.
- Motion: none beyond colour change on hover. The existing `prefers-reduced-motion` block stays.

## 5. Components

Each component is defined once in the stylesheet. Screens compose them.

1. **App bar.** Brand mark (clay circle with "PS"), desktop navigation, ⌘K search pill, sport switch (segmented pill), dataset label, "Advanced" toggle. Mobile: brand, search icon button, sport switch below the title.
2. **Navigation.** Desktop: top links. Mobile: bottom tab bar (see open question 1 for the exact item set).
3. **Highlight tile.** Solid hue fill, slate text. Label (12 to 13 px, weight 700), value (40 px), name line.
4. **Stat tile.** `--surface` card, label, value (mono), sub line.
5. **Solid KPI tile (mobile).** Solid hue, 2 by 2 grid.
6. **Data table (desktop).** Two header rows: group labels (Player, Time, Attack, Passing), then column labels. Sticky header. Rows 50 px. Numbers right-aligned, mono. Selected row has the primary edge. Sort indicator on the active column.
7. **Player row (mobile).** Avatar, name, club and position line, right-aligned goals value and minutes line. Row 66 px minimum.
8. **Chip.** Pill, 36 px tall on mobile. Active chip is ink-filled (`--text` background, `--page` text).
9. **Segmented control.** Pill track on `--surface-2`. Active segment is primary-filled with slate text.
10. **Result chip.** 36 px circle. W is olive fill, D is oat fill, L is fig fill. Letter in slate. Goals underneath in mono.
11. **Heat cell.** Primary tint from section 4.3.
12. **Ring.** SVG circle, 12-unit stroke, tertiary progress on a neutral track.
13. **Bar.** 10 px rounded track. Actual is primary, expected is secondary.
14. **Position avatar.** Initials on a solid fill: FW primary, MF secondary, DF tertiary, GK oat. Two-letter initials in slate.
15. **Position tag.** Mono 11 px pill, `--surface-2` fill, slate text.
16. **States.** Empty: dashed `--line` box with `--text-2` copy (existing `.empty` pattern). Loading: text only, matching the current "Loading…" copy. Error: fig left edge on the panel, slate copy with the error message. Stale data: oat banner with the existing "legacy data is stale" copy.
17. **Health status.** good = olive, warn = primary, bad = accent. Always with a text label.

## 6. Screens

### 6.1 Players

Desktop (1280 px), from the approved C2 mockup:

- App bar, then page title "Players" and a one-line subtitle (season, dataset, eligibility rule).
- Highlight row of four tiles: top scorer, most assists, most minutes, best pass accuracy.
- Filter row: position chips (All, GK, DF, MF, FW), stat-group chips (Overview, Attack, Passing, Defence, Discipline, Goalkeeping), minimum-minutes control, search. Current behaviour is kept.
- Table card with the grouped headers. Compare checkbox stays as the first column, so existing compare selection still works.

Mobile (390 px), from the approved mobile mockup:

- Brand row with search icon. Title and subtitle. Sport switch. Horizontally scrolling position chips. Horizontal highlight cards.
- Sort control pill. Player rows, tap to open the profile. Compare toggle moves to the row's trailing edge.
- Bottom tab bar.

Interaction is unchanged: column header click sorts, the stat group changes columns, search filters, and the selected player is kept in the URL.

### 6.2 Player profile

Desktop: approved bento layout.

- Hero card (rows 1 to 2, columns 1 to 5). Charcoal in dark, slate in light. Name, club, position, age, season tag, one-sentence summary, and three mini stats (apps, minutes, goals per 90).
- Goals tile (primary fill). Assists tile (secondary fill).
- Pass accuracy ring card (tertiary fill).
- Goals against expected card: primary bar for goals, secondary bar for expected.
- Last five card: result chips from the game log.
- Opponent splits card (heat ramp) with grouped headers (Time, Output).
- Shooting card (cactus fill): shots, on target, conversion, shots per goal, shots per match.

Mobile: approved mobile profile.

- Back bar with "Player profile" and the season tag.
- Hero: avatar, name, pills, summary.
- Solid KPI 2 by 2 grid (goals, assists, minutes, goals per 90).
- Last five row, opponent list with heat chips, shooting summary card, bottom tab bar.

Data sources (all existing):

- Season totals and opponent splits come from the dataset the page already loads.
- Last five and the match log come from `GET /api/players/:id/games`. Each game has a `result` of W, D, L or T, the opponent and the score.
- Goals per 90 is derived in the page as goals divided by minutes times 90. It shows a dash when minutes are zero.
- Pass accuracy and xG use the existing fields.

Shows "–" wherever a value is missing. Nothing is estimated.

### 6.3 Other views (same system, no approved mockup yet)

These views keep their current content and behaviour. They move onto the tokens and components above.

- **Teams.** Team table and detail card use the data table and stat tile.
- **Leaders.** Leader stat chips and the leaders list use player rows (mobile) and the table (desktop).
- **Compare.** Series colours: primary, secondary, tertiary (three series maximum, as today).
- **History compare.** Dataset selector uses the chip and segmented styles.
- **Match Center.** Game card uses the stat tile and the table.
- **Predictions.** Pending actuals are muted text. Settled actuals are slate text. A settled actual above the forecast gets an olive mark, and one below gets a fig mark, always with the sign shown as text. Scorecard best and worst rows use tinted fills.
- **Data health.** Status chips per section 5, item 17. Tables use the data table.

These views get mockups before they are built. See open question 2.

## 7. Information architecture

- Desktop and mobile use the same five primary destinations: Players, Teams, Compare, Predictions, More.
- "More" contains Leaders, History compare, Match Center and Data health.
- Player profile is a page reached from a player row. Back returns to the list. Players stays the active destination.
- Existing `data-tab` values (`players`, `teams`, `leaders`, `player`, `compare`, `history`, `match`, `predictions`, `health`) all stay. They become items in the new navigation.

The approved desktop mockup showed six top items, including Data health. Section 7 changes that to match mobile. See open question 1.

## 8. Behaviour that must not change

- URL view state. `parseViewState` and `buildViewUrl` in `public/view-state.js` keep their keys: `sport`, `view`, `dataset`, `player`, `game`, `pq`, `fixture`, `team`, `date`, `status`, `pmin`, `psort`, `pdir`. Bookmarks keep working.
- `public/prediction-sort.js` keeps its exports.
- API responses and data are unchanged.
- The page still loads `/view-state.js` and `/prediction-sort.js` from their current routes.

## 9. Architecture and build plan

Current state: `public/index.html` is a single file of 2,696 lines, with CSS, markup and JavaScript together. Note that the file was 2,521 lines when this design work started. Someone edited it in the meantime. The plan assumes the current file. Re-check before implementation starts.

Constraints from the tests:

- `test/api.test.js` makes 89 assertions against the text of `/`. They check element IDs, `data-*` attributes, function names and copy. Any intentional change must update the matching assertion in the same change.
- `test/view-state.test.js` and `test/prediction-sort.test.js` import the two public modules directly.

Plan scope. Phases 1 to 3 are the first implementation plan. Phase 4 waits for open question 2.

Phases. Each phase ends with `npm test` green and a visual check in both modes at 1280 px and 390 px.

1. **Tokens and CSS file.** Move the stylesheet out of `index.html` into `public/styles/theme.css` (tokens, both modes) and `public/styles/app.css` (components). Add explicit routes for both files in `server/index.js`, next to the existing `/view-state.js` route. Keep every ID and class the tests check. Add theme switching with `data-theme` on `<html>`, defaulting to the OS setting, with the choice stored in `localStorage` inside try/catch.
2. **Shell and navigation.** New app bar, desktop nav with More, mobile bottom tab bar.
3. **Players and Profile.** Components from section 5, both screens from section 6, both modes, both sizes.
4. **Remaining views.** Teams, Leaders, Compare, History, Match Center, Predictions, Data health, one at a time after their mockups are approved.
5. **Cleanup (optional).** Split the inline JavaScript. Separate task, separate spec.

## 10. Error handling and states

- Each view keeps its current loading and error copy. Only the styling changes.
- Missing values render as "–", as today.
- Failed loads show the fig error treatment. Stale data shows the oat banner.
- Narrow screens never hide data silently. Tables scroll horizontally inside their card on tablet widths. Mobile uses the row list.

## 11. Testing and verification

Automated:

- `npm test` stays green after every phase.
- New test: both stylesheets are served by the server and return CSS content type.
- New test: every token in section 4 is defined in both the light and dark blocks.
- New test: the contrast pairs in section 4 meet 4.5:1 for text and 3:1 for graphics, computed from the token values.

Manual, per phase:

- Players and Profile at 1280 px and 390 px, light and dark, compared against the approved C2 artboards.
- Keyboard: tab through the app bar, nav, filters, table headers and rows. Focus ring visible in both modes.
- Reduced motion: no transitions beyond colour change.

## 12. Risks

- Test coupling. Eighty-nine text assertions can fail on harmless markup changes. Mitigation: keep IDs and hooks, and update assertions only when behaviour changes.
- Concurrent edits. `public/index.html` grew by 175 lines during this design work. Mitigation: confirm the file's state before each phase, and keep phases small.
- Font change. Plus Jakarta Sans and JetBrains Mono load from Google Fonts, the same way Barlow does now. If the font fails to load, the system fallbacks are `system-ui` and `ui-monospace`. Numbers may shift width, so check tables after the change.
- Dark-mode contrast on heat cells. Verified by computation, not yet by eye on a real dataset.

## 13. Open questions

Resolved 2026-11-25: the user accepted every default below.

1. **Navigation set.** The approved desktop mockup showed six top items, including Data health. Mobile shows five plus More. This spec uses five plus More on both sizes. Confirm, or tell me Data health should be a top item on desktop.
2. **Remaining views.** Seven views have no mockup yet. Options: (a) I make mockups for them on the canvas before any of them is built, (b) build the shared system first (phases 1 to 3) and review each remaining view as it is built. Which do you want?
3. **Font.** Replace Barlow with Plus Jakarta Sans and JetBrains Mono, as in the approved mockups. Confirm.
4. **Theme default.** Follow the OS setting by default, with a manual toggle in the app bar. Confirm.
5. **Light page colour.** Ivory `#FAF9F5` page with white cards, as in the approved mockups, rather than pure white. Confirm.

## 14. Git

This project is not a git repository, so this spec is written to the file but not committed. Run `git init` and commit this file if you want version history.
