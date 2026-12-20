# Player Stat Lab UI redesign v2: design spec

Date: 2026-12-20
Status: Approved with revisions by the product owner on 2026-12-20. Implementation plan for UI-01/02: `docs/superpowers/plans/2026-12-20-ui-01-02-shell.md`.
Owner: dedicated UI agent (Claude). Worktree `../player-stat-ui`, branch `feat/ui-redesign`.
Supersedes `2026-11-25-ui-redesign-design.md` only where this document says so. Every other C2 requirement (section 3.3) stays in force.

## 1. Goal

The engineering output (3PM, PF, frozen evaluation, market quotes, football forecasts) has outgrown the interface. Nine primary tabs, nine AI Insights tabs, two tabs named Predictions, wide tables that hide injury status, and no daily research home make the intelligence hard to find and read. This redesign reorganises the product around what the user wants to do, without changing any model, agent decision, schema or backend behaviour.

## 2. Scope and boundaries

In scope: navigation shell, design foundation, page layouts, shared frontend components, frontend performance and stale-state handling, accessibility.

Out of scope for every UI PR: forecasting models, agent decision logic, database schemas, unrelated backend. UI-04 may add one read-only comparison endpoint (section 9). Anything else on the server is proposed to the owning agent, not done here.

### 2.1 Governing invariant

For the shell PR (UI-01/02): **every existing view, section, URL, handler and data request stays reachable and behaves exactly as before. Only the navigation chrome, tokens and page framing change.**

Every acceptance criterion in section 11 is checked against that invariant, not only on its own.

## 3. Decisions

### 3.1 Architecture

Incremental rebuild of the shell in place. Classic scripts, no bundler, query-parameter routing. React, Next.js and a build step are not introduced. A path router is rejected because it needs server changes and breaks existing bookmarks.

The shell is a presentation layer over the existing `state.view`, `state.predictionSection` and `state.insightsSection`. It does not add a second router.

### 3.2 URLs

No new URL parameters in UI-01/02. Today's keys keep working unchanged: `view`, `psec`, `isec`, `sport`, `competition`, `season`, and all filter keys. The shell derives the active destination and section from them. This supersedes the earlier `spec=` and `ssec=` proposal.

The PF branch adds `three-pm` and `pf` to `INSIGHTS_SECTION_IDS` in `public/view-state.js`. UI-01/02 makes the identical edit on the same line, so the two merge cleanly. There is one routing implementation. Root cause of "specialist links return to Overview": `INSIGHTS_SECTION_IDS` on main omits `three-pm`, so `parseViewState` drops it.

### 3.3 C2 requirements that stay

- Hues are fills and marks, never text. Text uses `--primary-text`, `--tertiary-text`, `--accent-text`.
- Text on any hue fill is `--text-on-hue`.
- Focus ring: 2px `--primary`, 2px offset, on every interactive element.
- No gradients, no drop shadows, no glow. Elevation is a border.
- Motion: colour change only, `prefers-reduced-motion` honoured.
- Colour never carries meaning alone: status always has a word.
- Type scale stays on the C2 pixel list (11, 12, 13, 14, 15, 17, 22, 26, 28, 36, 38, 40, 44, 50).
- Behaviour that must not change (C2 section 8): view-state keys, `prediction-sort.js` exports, API responses.
- Standing copy rules: no em or en dashes, no middle dots, no "unknown" as visible text. Use "n/a", "to" for ranges, commas. The review mockups used `·` and dash placeholders; the build uses "Questionable" and "n/a" instead.

### 3.4 Changes to C2

| Item | C2 | v2 |
|---|---|---|
| Palette | warm ivory and slate | cool neutral (section 6) |
| Typeface | Plus Jakarta Sans, JetBrains Mono numerals | Inter with tabular numerals; JetBrains Mono for diagnostics only |
| Desktop navigation | top tabs, five destinations plus More | collapsible left sidebar, nine destinations in three groups |
| Phone navigation | bottom bar Players, Teams, Compare, Predictions, More | bottom bar Today, Matches, Players, Predictions, More |
| Radius | 18 cards, pills | 12 cards, 8 controls; chips and segmented controls lose the pill shape |

## 4. Information architecture

Nine destinations in three groups. A destination or section appears only when it has real content for the current sport and competition. Nothing is rendered empty.

| Group | Destination | Sections (UI-01/02 mapping to existing state) |
|---|---|---|
| Workspace | Today | Overview: `view=today` (UI-03, basketball). Slate: `view=predictions`, `psec=today`. Changes arrive in UI-04. |
| Workspace | Matches | Match Center: `view=match` |
| Workspace | Players | Players `view=players`; Leaders `leaders`; Compare `compare`; Historical comparison `history`. Profile (`view=player`) stays under Players. |
| Workspace | Teams | `view=teams` |
| Intelligence | Predictions | Forecasts `view=predictions`, `psec=forecasts`; Agent Decisions `view=insights`, `isec=predictions`; Streaks `psec=streaks`. Football: the football predictions view, one section. |
| Intelligence | Specialists | 3PM `isec=three-pm`; Personal Fouls `isec=pf` (shown only once the PF module is registered in the module loader). |
| Intelligence | Performance | Accuracy `psec=accuracy`; Agent effectiveness `isec=performance`; Post-game `isec=postgame` |
| Intelligence | Research | Research findings `isec=research`; Strategy `isec=strategy`; Analyst `isec=analyst` |
| Administration | System | Data health `view=health`; Agent activity `isec=activity`; Agent overview `isec=overview`; Model health `psec=health` |

Notes:

- The duplicate "Predictions" label disappears. The AI Insights Predictions section (supported, unsupported, downgraded and pending selections with explanations) is preserved as Predictions, Agent Decisions.
- Existing legacy section strips inside Predictions and AI Insights stay in the DOM, hidden, so their handlers and ids are untouched. The shell section navigation drives the same state.
- Upcoming, Live and Results under Matches, Team analysis under Teams, and Market performance and Calibration under Performance are added when their screens exist, not before.
- Today is basketball-only. UI-03 makes Today the landing view for a basketball link with no `view` (for example `?sport=basketball`); a bare link still lands on football Players. Football Today is deferred: `/api/football/predictions` covers one competition and `/api/football/matches` is dataset scoped, so there is no per-day fixtures source yet.

### 4.1 Capabilities

Navigation is capability-based. `capabilities({sport, competition, matchAvailable, pfRegistered})` returns the flags each section declares in `needs`. Rules, each verified in code:

- **Specialists are NBA only.** `/api/agents/three-pm` takes `sport` and `season` but no competition, and the 3PM and PF models are NBA-specific. The `nba` flag is true for `sport === 'basketball'` with competition `null` (the live default, which is NBA) or `basketball:nba`. Under EuroLeague or WNBA the Specialists destination is hidden. A deep link (`isec=three-pm` or `isec=pf`) in that state redirects to Players and shows a notice. Football never shows Specialists.
- **Other agent sections keep today's reach.** Agent Decisions, Research, Performance and System agent sections stay available for any basketball competition, because hiding them would break the invariant (they are reachable today). `/api/agents/*` has no competition scoping, so this is a known risk reported to the agent owners as a follow-up; the UI does not hide it silently.
- **Predictions keep the live-dataset hand-off.** Today, Forecasts and Streaks stay visible for basketball and, as today, selecting them while a historical dataset is active switches the basketball dataset to live first.
- **Matches** requires the existing `matchAvailable` rule.
- **PF** appears when the page contains the `[data-insights-section="pf"]` control. The PF PR adds that control to `index.html`, so the section appears when PF merges and needs no change here.

## 5. Shell design

Desktop (1024px and up): sidebar left, top bar above content.

- Sidebar: 232px expanded, 64px collapsed. Brand, three labelled groups, destination items with an inline SVG icon and a label, collapse control at the bottom. Collapsed state shows icons with accessible names and tooltips. Preference persists in `localStorage` (`psl-sidebar`), try/catch as for the theme.
- Top bar: 64px. Sport switch, competition, season, date (when a view uses one), global search, settings, theme. Dataset selection and Advanced metrics move into a Settings popover. `#dataset`, `#adv` and `#datasetMeta` keep their ids so existing handlers work; `#datasetMeta` stays visible in the page as the polite status line.
- Page header: title, one line description, section navigation, actions slot. Replaces the per-view `h2` headings, which are hidden for shell-managed views.

Tablet (640 to 1023px): sidebar collapsed to icons by default, expandable as an overlay.

Phone (under 640px): no sidebar. Bottom bar: Today, Matches, Players, Predictions, More. When a destination in that list is unavailable, the next available destination fills the slot. More opens a sheet listing every other destination; Specialists is listed first. Section navigation becomes a horizontally scrolling strip under the title.

## 6. Design tokens

| Token | Light | Dark |
|---|---|---|
| `--page` | `#F7F8FA` | `#101113` |
| `--surface` | `#FFFFFF` | `#181A1E` |
| `--surface-2` | `#EEF0F3` | `#20232A` |
| `--line` | `#E3E6EB` | `#2A2E36` |
| `--line-strong` | `#D3D7DE` | `#383D47` |
| `--text` | `#101113` | `#F4F5F7` |
| `--text-2` | `#5A5F69` | `#A3A9B4` |

Hues and text variants are unchanged (section 3.3). New layout tokens: `--radius-card: 12px`, `--radius-control: 8px`, `--sidebar-w: 232px`, `--sidebar-w-collapsed: 64px`, `--header-h: 64px`.

Typography: Inter 400, 500, 600, 700, 800. `font-variant-numeric: tabular-nums` set on `body` so every number aligns. `--mono` remains as a legacy alias to the body face; `--diag` is JetBrains Mono for reason codes and diagnostics only.

A test computes WCAG contrast from `theme.css` for `--text`, `--text-2`, `--primary-text`, `--tertiary-text`, `--accent-text` on `--page`, `--surface` and `--surface-2` in both modes and fails below 4.5:1 for text.

Probability presentation (applies from UI-04): neutral probability heat scale. Green and red are reserved for outcomes and directional change. Model probability, historical accuracy, market probability, data reliability and availability are shown as separate columns, never merged into one colour.

## 7. Shared components

Built incrementally, each when its first screen adopts it, as plain DOM-string helpers plus CSS, compatible with classic scripts. Names: `AppShell`, `PageHeader`, `FilterBar`, `MetricCard`, `DataTable`, `PlayerCell`, `StatusBadge`, `ProbabilityCell`, `ChangeIndicator`, `DetailDrawer`, `EmptyState`, `LoadingSkeleton`, `FreshnessIndicator`.

UI-01/02 ships `AppShell` and `PageHeader`, and the CSS primitives for `EmptyState`, `LoadingSkeleton` and `StatusBadge`. The rest arrive with the screen that needs them. New helpers live in `public/app/ui-*.js` files under the 650-line budget.

Standard table behaviour (UI-04 onward): sticky header, pinned player name, sortable numeric columns, compact and comfortable density, column selector, persisted preferences, search across the full dataset, expandable details, default columns fit a 1280px desktop without horizontal scrolling.

## 8. Date-aware Today (UI-03)

The 3PM specialist covers a rolling horizon, so its counts cannot stand for "today". Today is parameterised by a window in the Africa/Lagos calendar.

| Window | Definition |
|---|---|
| Yesterday | previous Lagos calendar day, 00:00 to 24:00 |
| Today | current Lagos calendar day |
| Tonight | 17:00 today to 09:00 tomorrow Lagos time, shown explicitly in the control, so overnight NBA tip-offs are included |
| Tomorrow | next Lagos calendar day |
| Custom | any date |

Every count, shortlist and exclusion is computed from the rows whose `scheduledAt` falls in the selected window. The window is displayed beside the heading. Fixtures show times in WAT with a countdown. Before 09:00 Lagos time, Tonight is the window that began at 17:00 the previous day, so overnight games in progress are included. The window is in the URL as `twin` (and `tdate` for a custom date); Today is the default and is omitted.

Per-day forecast accuracy is not available: past dates in `/api/slate` carry no forecasts, because only the latest run is kept per target date. UI-03 therefore shows final scores for past games and the 3PM specialist's season to date frozen results, labelled as such. Per-day performance arrives with UI-06 and a read-only endpoint.

## 9. Projection changes (UI-04, basic)

No new table. Frozen 3PM runs already persist in `agent_runs.result_json` (read by `server/agents/three-pm-eval.js` and `three-pm-specialist.js`). Changes compare the latest run with the previous compatible run, matched on player id, game id and agent version, comparing projected minutes, expected 3PM, threshold probabilities and availability. The last viewed run id is stored in `localStorage`.

Open check before UI-04 starts: confirm `db:compact-payloads` does not strip `projections` from older runs. If it does, the comparison only reaches back to the oldest retained run, and the UI says so.

A read-only comparison endpoint is allowed only if client-side diffing of two run payloads is too heavy. Advanced change history, alerts and notifications stay in UI-07.

## 10. Performance

Baseline measured on 2026-12-20 against the live server (brotli, same machine):

| Request | Cold | Warm |
|---|---|---|
| `/` | 2 ms | 4 ms |
| `/api/competitions` | 9.0 s | 7.0 s |
| `/api/slate` | 3.1 s | 4 ms |
| `/api/agents/three-pm` | 12 ms | 11 ms |
| `/api/dataset?sport=basketball` | 75 ms | 18 ms |
| `/api/dataset?sport=football` | 32 ms | 11 ms |

`/api/competitions` returns 824 bytes in 7 to 9 seconds even when warm, so the cost is server computation, not payload. That is a backend item and is not changed here. It is reported to the platform owner as a follow-up. The frontend does not wait on it.

Targets: shell visible under 500 ms; cached navigation under 200 ms; search and filtering under 100 ms; first useful dashboard content under 1.5 s; competition API warm under 500 ms and slate API warm under 1 s (both backend targets).

UI obligations from UI-01/02 on:

- The shell is static markup in `index.html`, so it paints before any request. Capability pruning runs from the URL's sport before the first data response.
- The competition catalog is cached in `localStorage` and shown immediately, then revalidated. The picker never blocks the shell.
- Independent loading per dashboard section. Requests are cancelled on sport and competition change, responses are ignored when stale (existing token pattern), duplicate in-flight requests are shared.
- Secondary screens stay lazy through `PSLModuleLoader`.
- Mixed-state rendering is a P0 defect: after a sport or competition change the content region shows a busy state until the new scope's data has rendered; no view renders rows from one sport under another sport's header.

## 11. Acceptance criteria for UI-01/02

Checked against the invariant in section 2.1.

1. All existing functionality is reachable. A test enumerates every legacy view and section and asserts the navigation resolves to it.
2. Legacy URLs keep their filters and context. `parseViewState` and `serializeViewState` output is unchanged apart from the shared `three-pm` and `pf` addition.
3. Back and Forward restore the correct screen, destination and section.
4. Reload restores the correct screen.
5. Specialist deep links (`isec=three-pm`) open the 3PM section.
6. No football and basketball contamination during or after a sport or competition change.
7. No empty destinations: a destination with no available sections is hidden.
8. No duplicate prediction functionality: one Predictions destination, Agent Decisions preserved.
9. No regression to PF or 3PM features.
10. Keyboard: skip link, logical order, visible focus, Escape closes popovers and sheets, focus moves to the page heading on destination change.
11. Light and dark themes pass the contrast test.
12. `npm run architecture:check`, `npm test` and the Loopkeeper local review pass.
13. Visual pass at 375, 768, 1024, 1280 and 1440px, light and dark, for every shell-managed view that loads data. Anything not checked is reported.

## 12. Sequence

| PR | Scope |
|---|---|
| UI-01/02 | Design foundation, sidebar, header, capability routing, responsive shell |
| UI-03 | Today dashboard, date windows, fixtures |
| UI-04 | Specialist workspace, searchable projections table, basic changes |
| UI-05 | Player intelligence drawer |
| UI-06 | Unified performance dashboard |
| UI-07 | Watchlists, saved filters, change history, alerts |
| UI-08 | Remaining responsive work and the cross-screen accessibility audit |

Accessibility, phone layout and loading behaviour are part of every PR. UI-08 is the final audit, not the first time they are considered.

## 13. Coordination

- PF owns `server/agents/pf-*`, `public/app/ai-pf.js` and its migration. The UI agent does not touch them.
- Shared files the UI work edits and PF also edits: `public/index.html`, `public/app/core.js`, `public/app/runtime.js`, `public/app/ai-insights.js`, `public/view-state.js`. Edits stay small and additive. `core.js` (649), `runtime.js` (647) and `components.css` (645) are at the 650-line limit, so new UI code goes in new files and the old nav code removed from them nets negative.
- Rebase onto main after the PF PR merges. Do not merge UI-01/02 first if it would force PF to resolve conflicts it did not create.

## 14. Risks

- `test/api.test.js` and other tests assert against `index.html` text. Keep ids and data attributes; update assertions only where behaviour changes.
- The palette and radius change touches every view. Mitigation: token-level changes only, plus the five-width visual pass.
- Capability gating relies on `state.competition === null` meaning the NBA live default. Verified in `bootstrap.js` and `competition-manager.js`; covered by a test.
