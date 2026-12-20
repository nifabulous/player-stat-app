# Over 3PM Specialist

The Over 3PM Specialist (`three-pm-specialist`, `v6`) produces **odds-free,
shadow-only** discrete three-pointers-made (`3PM`) projections for upcoming NBA
games. It runs automatically inside the scheduled shadow workflow and never
modifies published betting recommendations.

## Model overview

The specialist uses a two-stage Beta-Binomial and Negative Binomial model:

1. **Minutes and attempts (`3PA`):** Estimates conditional minutes and
   `3PA` per minute using separate exponential half-lives (`minHalfLife = 4`,
   `rateHalfLife = 30`, `priorMinutes = 15`), adjusted by a shrunk opponent
   `3PA` allowance factor (`opponentPriorGames = 10`, bounded to `[0.88, 1.12]`).
2. **Shooting accuracy (`3P%`):** Shrinks observed `3P%` toward league average
   with a Beta-Binomial prior (`priorAttempts = 250`).
3. **Distribution:** Computes `p1Plus`, `p2Plus`, `p3Plus`, and `p4Plus` with a
   Negative Binomial distribution (`phi = 0.12`).

## Core modules

| Module | Responsibility |
| --- | --- |
| `server/agents/three-pm-specialist.js` | Loads pre-cutoff NBA history, scores upcoming rotation players, persists evidence (`three-pm-specialist-v6`), and writes `agent_runs` reports. |
| `server/agents/three-pm-injury.js` | Resolves game-scoped `player_availability_evidence` (`WHERE game_id IN (...)`) and fresh `player_injury_reports` so evidence never crosses games. |
| `server/agents/three-pm-minutes.js` | Reconciles active team minutes to 240 regulation minutes using conditional-minutes roles (`starter`, `rotation`, `bench`, `out`), separates `recentAppearanceRate` from `conditionalMinutes`, and refreshes `BUY_LOW_COLD_STREAK` and `LOW_VOLUME` signals post-reconciliation. |
| `server/agents/three-pm-teammate.js` | Computes with-versus-without splits on **per-minute `3PA` rate** and `deltaMinutes` separately (avoiding minutes double-counting), chooses the absent teammate by largest sample size, and records shadow-only `teammateAbsenceImpact`. |
| `server/agents/three-pm-eval.js` | Pure Node.js evaluator that settles exact frozen `p1Plus`–`p4Plus` predictions against finalized box scores, splits `byVersion`, `byCohort`, `confirmedDnp`, `missingPlayerGameRecord`, and `standalone`/`unspecified`/`sgm` market buckets. |
| `public/app/ai-three-pm.js` | Renders **AI Insights > 3PM**, including the above-the-fold **Frozen performance by version** card, **Top projected 3PM shooters**, hot-streak warnings, injury exclusions, and the searchable **All projected players** table. |

## API endpoints

| Method & path | Purpose |
| --- | --- |
| `GET /api/agents/three-pm?sport=basketball&season=2026/27` | Returns the latest `three-pm-specialist` report. Add `&runId=<id>` to retrieve a specific run (`400` invalid id, `404` missing). |
| `POST /api/agents/three-pm` | Runs the specialist immediately and returns the exact generated run. Accepts `{sport, season, horizonHours, gameId, now}`. |
| `GET /api/agents/three-pm/eval?sport=basketball&season=2026/27` | Returns live frozen performance by model version, exclusion splits, and closing pre-tipoff market comparisons. Accepts optional `agentVersion`. |

## Automatic scheduling

`runAgentShadowWorkflow` in `server/agent-operationalisation.js` runs both
`three-pm` (`runThreePmSpecialist`) and `three-pm-eval` (`runThreePmEval`)
automatically during scheduled basketball agent runs. You do not need to run
evaluation scripts manually to keep the **Frozen performance by version** card
up to date.

## Research and offline evaluation scripts

Use these Python scripts for deep offline analysis against a read-only database
snapshot:

```sh
# Settle exact frozen production runs by version, cohort, and DNP vs missing row
python3 -m ml.three_pm_frozen_eval --db data/app.db --season 2026/27
python3 -m ml.three_pm_frozen_eval --db data/app.db --season 2026/27 --agent-version 6

# Compare exact frozen forecasts against strictly pre-tipoff closing market lines
python3 -m ml.three_pm_frozen_market_eval --db data/app.db --season 2026/27

# Run chronological streak and shooting-accuracy prior ablations
python3 -m ml.three_pm_ablations --db data/app.db
```

## Cross-language parity

`test/fixtures/three-pm-parity.json` locks the base forecasting formula across
both JavaScript (`test/three-pm-specialist.test.js`) and Python
(`ml/test_three_pm_specialist.py`) without requiring `numpy` in the Node.js CI
job.
