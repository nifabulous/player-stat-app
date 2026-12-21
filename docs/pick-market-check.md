# Market check for picks

The market check decides whether the app shows a model candidate as a bet. It
starts from the bookmaker's probability with the margin removed. The model
changes that probability only in markets where settled picks have beaten the
bookmaker.

## Decisions

`server/pick-gate.js` returns one decision for each candidate:

| Reason | Meaning |
| --- | --- |
| `market-not-proven` | The market isn't in `PROVEN_MARKETS`. |
| `no-fair-price` | Only one side of the price is available, so the margin can't be removed. |
| `competition-not-covered` | The football match isn't a league match, so the evidence doesn't cover it. |
| `whole-number-line` | The basketball line can push, which the calculation doesn't cover. |
| `no-value-after-market-check` | The checked probability has no positive expected value at this price. |
| `stale-market` | The price is out of date. |
| `price-not-verified` | A submitted slip or planner pick doesn't match an approved candidate at the same price in the saved data. |
| `missing-price` | The candidate has no decimal odds above 1. |
| `missing-model-probability` | The candidate has no model probability between 0 and 1. |

A candidate without a reason is a bet. The Edge screener, Slip X-Ray, ticket
planner, ticket analysis agent, daily briefing, and AI analyst all use this
decision. Stake sizes use the checked probability, never the raw model
probability.

`PROVEN_MARKETS` starts empty, so the app shows no bets. The app still records
every model candidate, which lets the evidence grow.

The market check doesn't cover the specialist pages or
`/api/agents/alternate-lines`. Those surfaces keep their own decision rules.

## Review the evidence

Run the read-only report:

```sh
npm run picks:evidence
```

Add `-- --json` for machine-readable output. The report fits one model
weight on the earlier half of the settled dates, and then tests that exact weight
against the bookmaker on the later half. A market is `proven` when all of these conditions hold:

- At least 200 held-out picks across 30 games.
- At least 100 held-out bets across 30 games.
- The lower bounds of the log-loss improvement over the bookmaker and of the
  return are both above zero. The bounds use 3.4 standard errors, clustered by
  game. That keeps the chance of any false pass below 5% across up to 50 rows.
- Every price in the market is a confirmed standalone price, because approval
  covers the whole market.
- At least 95% of the held-out picks have a complete price, with every side,
  captured before the forecast cutoff, which is the decision time.

The other statuses are `collecting`, `not-proven`, `prices-missing`,
`context-only`, and `check-price-type`. The last status means that the results
pass, but the prices are same-game or unlabeled. Football prices are always unlabeled. To clear this status, confirm
from the saved captures that each price is an ordinary single-bet price, and
describe that check in the pull request. Same-game prices never qualify.

NBA evidence excludes whole-number lines because they can push. Football
evidence covers league matches only, because cup scores can include extra time.
The `skipped` column counts picks without a complete saved price from before the
forecast cutoff.

A status describes the model's recommended picks in a market, not every outcome in
it. The model saves each recommendation before the game starts, by a fixed rule,
and the market check receives only those picks. The report uses
only the current model version, so a version change starts the evidence again.
Increase the model version whenever the recommendation rule changes. For football, the report also
shows an `all-outcomes` row for context. That row can't approve a market.

## Approve a market

1. Run `npm run picks:evidence` and confirm that the status is `proven`,
   or clear `check-price-type` as described earlier.
2. Add the market and its reported weight to `PROVEN_MARKETS`, for example
   `'basketball:turnovers': {modelWeight: 0.3}`.
3. Include the report row in the pull request.

Remove the entry if a later report no longer shows `proven`.
