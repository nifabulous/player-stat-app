# UI-04 Specialist Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** One shared workspace for the 3PM and Personal Fouls specialists: a single searchable projections table that fits a 1280px desktop, availability next to the player name, plain-language reasons, and basic projection changes between runs.

**Architecture:** A pure client model (`specialist-model.js`) normalises both specialists' rows and owns filters, sorting, thresholds and reason text. `specialist-table.js` renders the table, `specialist-workspace.js` renders the sections and loads data. `renderThreePmSection()` and `renderPfSection()` delegate to the workspace, so routing, loaders and run buttons are unchanged. One read-only endpoint, `GET /api/agents/specialist-changes`, diffs two stored runs from `agent_runs.result_json`. No new tables.

## Global Constraints

- Invariant: both specialists keep their loaders, run buttons, search and every figure they show today; nothing is removed, only reorganised.
- No change to models, agent decisions, schemas or stored data. One read-only endpoint only.
- 650-line budget per file. Copy rules: no em or en dashes, no middle dots, "n/a" for missing values.
- Probabilities use a neutral heat scale. Green and red are used only for directional change.
- Changes compare runs of the same agent version only. Thresholds for a meaningful change: minutes 1, expected value 0.1, any threshold probability 3 points, or any availability change. They are shown to the user.
- Verified before starting: `db:compact-payloads` does not touch `agent_runs`; stored runs keep full `projections` (332 rows in each of the last four runs on the live copy).

## Tasks

- [ ] **Task 1: Changes endpoint.** `server/agents/specialist-changes.js` with `diffProjections` and `getSpecialistChanges`, route in `agent-insights-route.js`, tests with real `agent_runs` rows (same version baseline, requested baseline, version change, no previous run, same run, added and removed rows).
- [ ] **Task 2: Client model.** `public/app/specialist-model.js` and tests: reason text for every code in use, row normalisation for both agents, filters, search, sorting, thresholds, column preferences.
- [ ] **Task 3: Workspace.** Table, sections (Overview, Projections, Changes, Market comparison where data exists, Performance where data exists, Model information), `ssec` URL state, loader and static allowlists, CSS, delegate the two renderers.
- [ ] **Task 4: Verify.** Full tests, browser pass at 375, 768, 1280, 1440 in both themes, Loopkeeper, PR.
