# Repository Guidelines (player-stat-app)

## Pre-Push & Pull Request Workflow (Required)

- Work on a descriptive branch off `main`; never commit or push directly to `main`.
- After final edits and committing on the branch, always run all three checks before pushing to `origin` or opening/updating a Pull Request:
  1. `npm run architecture:check`
  2. `npm test`
  3. `npm run review:local -- --committed --fail-on-p1 --json`
- Address any `P1` findings (and actionable `P2` findings) reported by Loopkeeper locally, commit the fixes, and re-run tests + `npm run review:local -- --committed --fail-on-p1 --json` before pushing.
- A local git `pre-push` hook (`scripts/pre-push-loopkeeper.sh`, installed via `npm run hooks:install`) enforces `review:local` automatically before branch pushes when the current commit has not yet passed locally.
