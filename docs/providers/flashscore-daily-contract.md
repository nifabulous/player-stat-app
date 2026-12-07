# Flashscore daily capture contract

The fallback importer accepts a sanitized JSON artifact, not browser cookies, a browser profile, or a live tab. The
artifact must contain:

- `capturedAt` as an ISO UTC timestamp;
- `sport: "basketball"`, `league: "NBA"`, and the requested season;
- stable provider team IDs and team URLs;
- stable provider game IDs, scheduled UTC time, status, source URL, and final score when complete;
- the complete player table for each final game, including stable player IDs/URLs, team ID, minutes, provider PTS, and
  count columns;
- profile or roster position evidence only when it is actually present.

The parser requires a fresh capture for a requested game date (within 36 hours of the UTC date), rejects incomplete
final player tables, and never reads cookies or credentials from the capture. It preserves raw provider observations and
payload hashes in the canonical database.

Feasibility status: the parser and fallback isolation are implemented and tested. Unattended Flashscore collection still
requires a permitted capture workflow that can reliably produce this artifact; until that workflow is verified, set
`PSL_FLASHSCORE_CAPTURE` to a fresh manually produced artifact. A stale 257-game historical snapshot is backfill input
only and is never treated as today's daily capture.
