# Repository Guidelines (player-stat-app)

## Pre-Push & Pull Request Workflow (Required)

- Work on a descriptive branch off `main`; never commit or push directly to `main`.
- After final edits and committing on the branch, always run all three checks before pushing to `origin` or opening/updating a Pull Request:
  1. `npm run architecture:check`
  2. `npm test`
  3. `loopkeeper local-review --committed --fail-on-p1 --json`
- Address any `P1` findings (and actionable `P2` findings) reported by Loopkeeper locally, commit the fixes, and re-run tests + `loopkeeper local-review --committed --fail-on-p2 --json` before pushing.
- If after 2 review rounds only `P3` findings remain (`0` `P1`, `0` `P2`), record each remaining `P3` as a GitHub Issue (`gh issue create --label bug` or appropriate label with file/PR context) to fix later instead of looping further, and proceed to push/merge once CI passes.
- Install the Loopkeeper gate once with `loopkeeper hooks install`. The managed pre-push hook enforces `loopkeeper local-review` automatically before branch pushes when the current commit has not yet passed locally.
- Use the released Loopkeeper `0.3.0` for this workflow. Install the exact
  release in the user tool environment, for example:
  `uv tool install --force loopkeeper==0.3.0`.
- A gate failure exits `5`; configuration or usage errors exit `2`.
- Configure the model and API key through Loopkeeper's user-level config and key file, never through this repository's `.env`.
