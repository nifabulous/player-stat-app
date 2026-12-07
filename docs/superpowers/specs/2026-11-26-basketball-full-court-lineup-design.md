# Basketball Full-Court Lineup Design

## Goal

Make the basketball Match Center lineup feel like a real game view instead of a list. The detail page will show both teams on one responsive full-court graphic, with five starters positioned by basketball role and lightweight interaction for inspection on desktop, mobile, keyboard, and touch devices.

## Approved direction

Use the existing Match Center detail response and the verified 2026/27 Basketball-Reference position registry. Do not add a new provider or database table for this visual layer. The server returns `started`, the verified primary/secondary positions, `played`, availability, minutes, points, and box-score counts; the frontend transforms those fields into a court layout.

### Court layout

- Render one horizontal full-court graphic with the away team on the left and the home team on the right, matching the reference Match Center convention.
- Draw the court with app-owned HTML/CSS (not a browser default control and not a canvas-only surface) so it remains responsive, selectable, and accessible.
- Put each team name, color, and score in a compact center scoreboard band.
- Place starters in tactical role slots: PG, SG, SF, PF, and C. Normalize the verified primary/secondary positions and use adjacent-role fallbacks when needed, so duplicate real positions can still form a legal five (for example, two centers can occupy C and PF). The marker shows the player's real position and the tactical slot separately. Generic `G`/`F` values expand to their valid role families rather than being silently treated as one exact role.
- Keep the player marker transparent: the portrait is the visual anchor, the name and role sit directly on the court, and no dark rectangular card surrounds the image/name. The portrait image must fill the same circle that clips it, without inheriting the shared list-picture margin.
- Keep the C marker vertically centred in each team half, while the other roles occupy their perimeter/wing slots; this matches the reference basketball lineup convention more closely than placing the center in a lower corner.
- Use a readable 2–1–2 tactical shape in each half: the guard pair stays on the outer perimeter, the forward pair sits closer to the basket, and C is the literal centre of that team half. The left/away half mirrors the right/home half so both teams face the centre line. Tactical placement is independent of the player's verified roster position; a second C can therefore appear in the PF slot while remaining labelled C in the roster detail.
- Draw the full geometry that makes the court legible at a glance: outer boundary, midline and centre circles, lane/key, free-throw circle, restricted area, backboard/hoop, lane hash marks, and the long three-point corner runs joined to a wide three-point arc. Geometry is an app-owned responsive SVG viewBox (with CSS-owned theming) so the joins scale together rather than drifting as the card changes size.
- When a starter has no resolved position, place them in the first open tactical slot for that game and keep the roster position visibly unknown in the detail row. This is a lineup placement only; it never changes the canonical position.
- Preserve the existing bench and unavailable/DNP lists underneath the court. Those lists remain the source of truth when a provider supplies more than five players or position data is incomplete.

### Roster detail columns

- Under the court, show Away on the left and Home on the right in aligned columns.
- Each column contains Starters, Bench, and Unavailable / DNP groups with counts, player portraits, real roster positions, and tactical slots when a starter is playing outside that position.
- Every roster row is a keyboard-safe button linked to its court marker by the canonical player key. Status badges distinguish
  Starter, Bench, and Unavailable/DNP; a selected row receives the same highlight as its marker.
- A player who played zero minutes or scored zero remains in the reported group; only `played === false` or `availabilityStatus === 'did-not-play'` belongs in Unavailable / DNP.

### Interaction

- Player markers are buttons, not passive text, so they can be reached with keyboard and touch.
- Hover and keyboard focus highlight the marker, its position label, and the matching player card.
- Click/tap selects a player and opens a compact stat popover containing name, position, starter status, minutes, points, rebounds, assists, 3PM, and availability when applicable. On narrow screens the popover becomes a full-width inspector directly below the court so it cannot be clipped.
- A second click or Escape closes the popover. Focus stays on the selected marker after close. Selected markers expose `aria-expanded` and point to the inspector with `aria-controls`.
- The interaction is progressive: if motion is disabled or unavailable, the same information remains readable without animation.
- Motion stays restrained—small scale/opacity transitions only—so the court never shifts while the user reads it.
- The lineup toolbar exposes a compact-court density toggle and a short source/freshness context line. Source and fetch time
  come from the selected game provider; missing freshness is shown honestly rather than inferred from the browser clock.

### Responsive behavior

- Desktop and tablet use the full court at a readable aspect ratio, with player markers sized from the available width.
- Phones keep the same horizontal court, scale it to the content width without introducing page-level horizontal scrolling, and move the stat popover below the court if there is not enough room beside the marker.
- No horizontal scrolling is introduced by the court or popover.
- Existing box-score tables remain below the visual lineup for detailed comparison and screen-reader-friendly tabular access.

### Data and edge cases

- Use the verified primary position first, then secondary position, then the game-line/provider position as a fallback. The slot matcher must be deterministic, preserve primary-role preference, and only use adjacent tactical fallbacks when a preferred slot is already occupied.
- Treat `started === true` as a starter. Players with `played === false` or `availabilityStatus === 'did-not-play'` remain in unavailable/DNP, never on the court.
- If fewer than five starters are supplied, render the available markers and show a short “provider lineup incomplete” note. The board never promotes a bench player to fill the missing starter.
- If no lineup is supplied, retain the existing empty state explaining that the provider has not supplied lineup data yet.
- Keep team order, score, and status from the existing match payload.

## Component boundaries

- `basketballCourtLineup(data, selectedPlayerId)` owns the horizontal court, both team halves, marker data, inspector, and aligned roster columns.
- `basketballPlayerMarker(player, side, slot)` owns the accessible button and stat attributes.
- `basketballTeamDetailColumn(group, side)` owns the side-by-side starter, bench, and unavailable sections below the court.
- A small delegated interaction handler in the existing runtime module manages selection, Escape, and focus; no global event listeners per marker.
- CSS owns court geometry, position slots, selected/focus states, and responsive layout. The court should remain in the existing component stylesheet rather than creating a monolithic new module.

## Verification

- Add source-contract tests for court markup, all five role labels, accessible marker buttons, and the stat popover hook.
- Add tests for position normalization, combined/generic position behavior, unknown-position fallback, and the accessible selected-marker/popover relationship.
- Run the complete Node test suite, architecture budget check, and performance smoke test.
- Verify in the browser at desktop and phone widths, including keyboard focus, click/tap selection, Escape close, missing positions, and a game with no lineup data.

## Non-goals

- No drag-and-drop tactics board.
- No new lineup provider or live tracking feed.
- No removal of the existing tables or bench/DNP information.
