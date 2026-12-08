# Player Stat Lab review policy

Loopkeeper reviews are advisory evidence. A human owns the decision to change,
merge, or deploy code. Never infer approval from a passing check or a model
verdict.

## Categories

- functional
- point-in-time-integrity
- statistical-calibration
- architecture-budget
- ui-copy-safety
- security
- verification

## Scope

Review all changed server, ML, frontend, SQL migration, test, and CI workflow
files. Prioritize behavior that could cause:

1. **Future data leakage (`cutoffAt` / pre-cutoff violations):** Forecasts, market
   lines, confirmed lineups, availability evidence, or training exports reading
   records observed after cutoff or settled outcomes from future dates.
2. **File-budget violations (`<= 650` lines):** Any source file under `public/`,
   `server/`, `ml/`, or `scripts/` exceeding 650 lines (`scripts/check-architecture.js`).
3. **Statistical or settlement bugs:** Integer-line push misgrading, wrong
   conditional vs unconditional availability math, SGM Over/Under sign errors,
   unbounded Kelly stakes, or fabricated missing market odds/outcomes.
4. **UI copy & route regressions:** Unlisted modules missing from `APP_MODULES`
   or `public/app/module-loader.js`, unsafe HTML rendering (`esc()`), or
   prohibited UI characters (`·`, `–`, `—`, `|`) tested by `test/ui-copy.test.js`.

Every finding needs concrete evidence, an affected file and line when
available, impact, and a focused remediation suggestion. Do not invent a
finding from formatting preference or unsupported speculation.

## Severity

- **P1:** likely data leakage, security defect, or correctness/settlement bug
  that should block merge.
- **P2:** meaningful regression risk, calibration leak, query performance issue,
  or missing coverage that should be fixed soon.
- **P3:** lower-risk improvement that does not block merge.

## Lifecycle

A finding is NEW on its first appearance for a head, OPEN while it is still
present in a later round, and RESOLVED only when the diff shows the change
that fixes it. Do not mark a finding RESOLVED from a claim in a comment or
from an absence of evidence; unavailable evidence is not a resolution.

## Data handling

Do not request, reproduce, or store API keys, tokens, `.env` values, or raw
database dumps. Reference paths, field names, counts, and bounded redacted
examples only.

## Automation boundary

Loopkeeper may publish a bounded review comment because this repository
explicitly opts into the posting workflow. It must not edit files, push
branches, merge pull requests, or change repository settings.
