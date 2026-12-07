# Match Center and Rookie Leaderboards

## Goal

Make basketball Match Center a first-class destination that can be opened from the navigation, browse the current season's games, and show a lineup-style player view. Add a trustworthy rookie flag derived from canonical debut history and a rookie-only leaders filter for basketball.

## Design

- The basketball game catalog comes from canonical `games` rows for the active NBA season, with date/search/status filtering in the browser. The existing game-detail endpoint remains the source of truth for scores and player lines.
- Match Center will show results and fixtures directly, with a date filter and team search. A detail page will show a scoreboard, team comparison, and lineup cards split into starters, bench, and did-not-play/availability rows.
- Rookie status is derived from the player's earliest canonical NBA appearance: a player is a rookie when their first known NBA season is the active season. Missing history remains unknown and is excluded from rookie-only leaderboards rather than guessed from age.
- The rookie filter is basketball-only, persisted in the URL, and keeps the existing stat and per-game/season-total controls.

## Implementation order (TDD)

1. Add red tests for basketball game catalog/detail lineup data and rookie classification.
2. Implement server queries and API routes.
3. Implement Match Center catalog/detail rendering and navigation state.
4. Implement rookie metadata, leaders filter, and URL persistence.
5. Add focused styles and browser verification at desktop and phone widths.
6. Run the full test suite, architecture check, and performance smoke test.

## Acceptance criteria

- Clicking Match Center while on Basketball opens a usable game list without selecting a player first.
- Results and upcoming fixtures are visible, searchable by team, and selectable into a detail view.
- Basketball detail has lineup cards with starter/bench/status labels and player box-score columns; scheduled games explain when lineups are not yet supplied.
- Rookie status is present in the player data, visible on basketball player rows/profile, and never inferred solely from age.
- Leaders has a Rookie-only filter for Points, Rebounds, Assists, 3PM, Steals, and Blocks; the filter survives refresh/back-forward URLs.
- Existing football Match Center, player profile links, and all existing tests remain intact.
