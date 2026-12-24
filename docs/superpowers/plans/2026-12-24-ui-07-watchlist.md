# UI-07 watchlist, saved views and change history implementation plan

**Goal:** Follow chosen NBA players, see what changed for them since the last visit, and return to a filtered page by name.

**Architecture:** A read-only endpoint, `GET /api/agents/player-changes`, reads stored specialist runs and stored injury snapshots and returns the current state, the history and the dated changes for up to 60 players. The watchlist, the saved views and the time of the last visit live in the browser. No schema, model, agent or pick-gate changes.

## Invariants

1. Every change shown comes from two stored records: two completed runs of the same specialist version, or two injury snapshots. The page never infers a change.
2. With an empty watchlist, the app makes no extra request.
3. Nothing is presented as a bet, and no price or edge is shown.
4. A saved view is a URL that the app can already restore. It adds no second routing scheme.

## Scope

| Spec item | Decision |
| --- | --- |
| Watchlist | NBA players, stored in the browser, up to 60. Followed from the player drawer, the specialist table and the Watchlist page |
| Watchlist filter | A **Watchlist** filter in both specialist tables |
| Change history | Per player and game: minutes, expected value and probabilities at each run. The specialist **Changes** section can compare with any stored run |
| Alerts | In the app: an unread count on the Watchlist destination, a list on the page and a short list on Today |
| Browser or phone notifications | Not included. They need a permission prompt, and on a phone a service worker |
| Saved filters | Named views of any page. The specialist filter, search and sort move into the URL so that they can be saved |
| Football | Not included. Football has no player drawer, specialist runs or injury snapshots |
| Sync between devices | Not included. It needs a table, and schema changes are out of scope for the redesign |

## What counts as a change

| Change | Source | Rule |
| --- | --- | --- |
| Availability | `player_injury_reports` | The status differs from the player's previous row. A cleared injury reads as no longer on the injury report |
| Projection | `agent_runs` | The limits in `server/agents/specialist-changes.js`: 1 minute, 0.1 expected, 3 points of probability |
| No longer projected | `agent_runs` | The player's game had not started when the later run finished |

A new game entering the forecast horizon is not a change. A model version change is not a change, because it moves every number.

A change is unread when it is later than both the last visit to the Watchlist page and the moment the player was added.

## Part 1: endpoint (first pull request)

**Files**

- Create `server/agents/player-changes.js`: `getPlayerChanges(db, {playerIds, season, now, days})` and `readPlayerIds(text)`.
- Modify `server/agents/specialist-changes.js`: export `snapshot` and the run query, and return `runs` (stored runs that the latest run can be compared with).
- Modify `server/agent-insights-route.js` and the route condition in `server/index.js`.
- Modify `docs/architecture.md`.
- Test `test/player-changes.test.js`, `test/specialist-changes.test.js`.

**Response**

```
{season, generatedAt, days, injuriesCheckedAt,
 specialists: {'three-pm': {completedAt, agentVersion, comparedFrom, complete} | null, pf: ...},
 players: [{playerId, name, team,
   availability: {status, comment, source, observedAt} | null,
   nextGame: {gameId, scheduledAt, status, opponent, home} | null,
   games: {'three-pm': [{gameId, matchup, scheduledAt, points: [{runId, at, agentVersion, minutes, expected, probabilities}]}], pf: [...]},
   changes: [{id, at, kind, agent, ...}], changesOmitted}],
 missing: [ids that match no player]}
```

Parsed runs are cached by run ID because a completed run never changes.

The endpoint describes the present. It is not an "as of" query and does not feed an evaluation.

## Part 2: watchlist (second pull request)

**Files**

- Create `public/watchlist.js` (loaded with the shell): storage, follow buttons, unread count, refresh.
- Create `public/app/watchlist-model.js` (pure) and `public/app/watchlist-page.js` (page, Today list, drawer history).
- Create `public/styles/watchlist.css`.
- Modify `public/shell-nav.js`, `public/shell.js`, `public/view-state.js`, `public/app/module-loader.js`, `public/app/runtime.js`, `public/index.html`, `public/app/today.js`, `public/app/player-drawer.js`, `public/app/specialist-model.js`, `public/app/specialist-table.js`, `public/app/specialist-workspace.js` and the allowlists in `server/index.js`.
- Test `test/watchlist.test.js`, and update the navigation, URL, module loader and specialist tests.

**Behaviour**

- Follow buttons are toggle buttons with a name that includes the player.
- The page is a table on desktop and cards on a phone, from the same markup.
- Opening the page marks changes as read, and keeps the **New** label until the next visit.
- Refresh runs on load, every 5 minutes while the tab is visible, and after the list changes.

## Part 3: saved views (third pull request)

**Files**

- Create `public/saved-views.js`: storage, the panel in the page header, save, open, rename and delete.
- Modify `public/view-state.js`, `public/app/bootstrap.js` and `public/app/specialist-workspace.js` for the specialist filter, search and sort in the URL, and for choosing the run to compare with.
- Test `test/saved-views.test.js`, `test/view-state.test.js`, `test/specialist-workspace.test.js`.

A saved view drops the open drawer and any player that the page does not use. Opening one goes through the same restore path as Back and Forward.

## Checks for each part

- `npm run architecture:check`, `npm test`, Loopkeeper with no open P1 or P2.
- Parts 2 and 3: 375, 768, 1024, 1280 and 1440 px, light and dark, keyboard only, no console errors, no page overflow, on a copy of the live database.
