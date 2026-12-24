# Code ownership and file-size guardrails

The browser shell and forecast engine have been split into responsibility-specific
modules:

- `public/index.html` is now the HTML shell. Browser behavior lives under
  `public/app/` in focused core, history, prediction, view, profile, Match Center,
  runtime, and bootstrap modules. `public/app/module-loader.js` keeps feature
  scripts allowlisted and loads each dependency chain once when its view opens;
  the initial shell therefore does not download history, prediction, profile,
  or Match Center code unnecessarily.
- `server/predictions.js` is now a small facade. Forecast math, generation and
  settlement, evaluation, and query/history mapping live in separate
  `server/prediction-*.js` modules.
- `server/http-response.js` owns response compression, ETags, conditional 304s,
  and cache headers. Large JSON/text responses negotiate Brotli or gzip.
- `server/background-reports.js` keeps slow reports ready and decides when to
  rebuild them. `server/report-worker.js` builds them on a worker thread with the
  same route code and a read-only connection. The worker ends when it is idle,
  which releases several hundred megabytes. If the worker fails, the server
  builds the report itself.
- Query modules paginate prediction and player-game responses at the SQL boundary;
  the browser also renders forecast tables in 50-row pages and renders only the
  active view during shared navigation updates.
- Feature navigation prepares the requested module before rendering, so refresh,
  deep links, and browser Back/Forward remain safe while loaded modules are
  cached for the rest of the session.
- `server/performance-report.js` aggregates the pregame selections from
  `server/nba-paper-report.js` for `GET /api/performance/report`, which
  `server/performance-route.js` serves. The endpoint only reads, and keeps same
  game and unlabeled prices apart from standalone prices.
- `server/agents/player-changes.js` compares stored specialist runs and stored
  injury snapshots for `GET /api/agents/player-changes`. The endpoint only
  reads. The watchlist itself stays in the browser.
- `server/import-run-policy.js` centralizes hash/change decisions and prevents an
  unchanged daily import from rebuilding the basketball read model.

Every source file under `public`, `server`, `ml`, and `scripts` has a 650-line
budget. The check fails if a new file crosses that budget.

Run the guard with:

```sh
npm run architecture:check
```

Performance and storage checks:

```sh
npm run storage:report
npm run storage:retention:dry-run
npm run performance:smoke
```

The storage report is read-only. It reports free space, the SQLite database,
backup copies, and raw data directories. Retention planning never deletes or
moves files without a separate, explicitly approved operation. An approved
retention run must name exact old backup files and moves them into a timestamped
archive; it never deletes by default.

The local API emits ETags and compressed responses when the client advertises
`br` or `gzip`. Fingerprinted static assets are immutable; unversioned direct
requests are revalidated for 60 seconds. Stable historical reads have bounded
private caches, while mutable prediction and import responses remain
`no-store`. `npm run performance:smoke` fails when the documented endpoint
latency or payload budgets are exceeded.

The native ES-module/bundler migration remains deferred. The current allowlisted
classic-script loader is intentionally retained until measured cache and module
behavior justify introducing a build step.

The goal is not a small file count by itself. Each module should have one reason
to change, a narrow public surface, and tests close to the behavior it owns.
