# Repository Guidelines (`player-stat-app`)

Follow these guidelines when making changes in this repository. They reflect the
actual engineering workflow, CI checks, and runtime setup.

## Branch and worktree workflow

- Never commit or push directly to `main`.
- Create a descriptive feature or fix branch off `origin/main` (for example,
  `feat/...`, `fix/...`, or `docs/...`).
- When another agent or process has uncommitted edits in the main checkout, use
  an isolated `git worktree` off `origin/main` so changes never collide:

  ```sh
  git fetch origin main
  git worktree add -b <branch> /tmp/<worktree-name> origin/main
  ```

- Remove the temporary worktree after the PR merges (inspect any remaining
  untracked or modified files if Git refuses removal):

  ```sh
  git worktree remove /tmp/<worktree-name>
  ```

- Never commit untracked local data directories (`data/football-data/`,
  `data/football-sharp/`, or `data/exports/`).

## Pre-push checks and Loopkeeper review

After final edits and committing on your branch, run the checks that apply
before pushing to `origin` or opening a pull request:

1. `npm run architecture:check` (enforces the 650-line budget per source file)
2. `npm test` (full Node.js test suite)
3. `python3 -m unittest discover -s ml -t .` (when touching `ml/` or shared
   fixtures)
4. `loopkeeper local-review --committed --fail-on-p1 --json`

### Loopkeeper `0.6.0` rules

- Pin Loopkeeper to `0.6.0` in your user tool environment:

  ```sh
  uv tool install --force loopkeeper==0.6.0
  ```

- Install the pre-push hook once with `loopkeeper hooks install`.
- Configure the model and API key in Loopkeeper's user-level config and key
  file, never in this repository's `.env`.
- Gate failures exit `5`; configuration or usage errors exit `2`.
- Fix `P1` findings and actionable `P2` findings locally, commit the fixes, and
  re-run tests plus `loopkeeper local-review --committed --fail-on-p2 --json`.
- If only `P3` findings remain after 2 review rounds (`0` `P1`, `0` `P2`), log
  each remaining `P3` as a GitHub Issue (`gh issue create`) instead of looping
  further.
- Known Loopkeeper `0.6.0` quirk: `counts.p2` counts *resolved* `P2` findings,
  so the pre-push hook can exit `5` even when `newOrOpen` is `0`. Only pass
  `--no-verify` when the review run has `0` open `P1`/`P2` findings (or the user
  explicitly approves) and record the Loopkeeper run ID in the PR body.

## Pull requests and CI

- Both GitHub Actions jobs (`CI/test` and `CI/python-test`) must pass before
  merging.
- Do not add Python or `numpy` dependencies to Node.js tests executed by
  `CI/test`. Use shared JSON fixtures (for example,
  `test/fixtures/three-pm-parity.json`) to verify JavaScript and Python parity.
- Squash-merge clean PRs once CI is green. If `gh pr merge --delete-branch`
  prints a local checkout error because `main` is checked out in a sibling
  worktree, ignore that local git warning after confirming the PR merged on
  GitHub.
- After a feature PR has zero open P1 or P2 Loopkeeper findings and both CI
  jobs are green, create or update the PR and enable protected squash
  auto-merge with `gh pr merge --auto --squash` without waiting for another
  confirmation. This standing repository instruction authorizes that workflow.
  Never bypass branch protection or required checks. Record the final
  Loopkeeper run ID in the PR body. Use `--no-verify` only when the known
  resolved-P2 counting quirk blocks the push despite zero open P1 or P2
  findings.

## Live server deployment

The local server on `http://localhost:3000` runs from a separate checkout at
`/Users/olaniyi.oladokun/player-stat-run` (managed by `launchd` service
`com.playerstat.server`). After merging server or UI changes to `origin/main`:

```sh
git -C /Users/olaniyi.oladokun/player-stat-run fetch origin main
git -C /Users/olaniyi.oladokun/player-stat-run checkout --detach origin/main
PID=$(lsof -tiTCP:3000 -sTCP:LISTEN || true)
if [ -n "$PID" ]; then kill "$PID"; fi
```

`launchd` restarts the server automatically on `kill`. Verify with a quick
`curl` health check against `http://localhost:3000`.

## Coding and testing conventions

- Keep every source file under `public`, `server`, `ml`, and `scripts` at or
  below **650 lines**. Extract focused helper modules instead of growing large
  files.
- Keep user-facing UI copy free of middle dots, en/em dashes, and pipe
  separators (`test/ui-copy.test.js` enforces this).
- Never use SQL `CAST(... AS REAL)` on unvalidated JSON fields; validate types
  and ranges in application code.
- Always normalize ISO-8601 timestamps to UTC instants before comparing or
  sorting events.
- Keep **SGM** and **unspecified** market quotes separate from explicitly
  verified **standalone** quotes in evaluations and simulated ROI metrics.
- Document new features and operational changes using the
  [Google developer documentation style guide](https://developers.google.com/style):
  use active voice, present tense, concise sentences, clear headings, and
  verified commands.

## Key documentation

- [README.md](README.md): setup, live data sync, and daily operations.
- [docs/architecture.md](docs/architecture.md): module ownership and file-size
  guardrails.
- [docs/three-pm-specialist.md](docs/three-pm-specialist.md): Over 3PM
  Specialist (`v6`), automatic evaluation, API routes, and research scripts.
