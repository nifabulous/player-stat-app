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
planner, and ticket analysis agent all use this decision. Stake sizes use the checked probability, never the raw model
probability.

`PROVEN_MARKETS` starts empty, so the app shows no bets. The app still records
every model candidate, which lets the evidence grow.

The market check doesn't cover the specialist pages or
`/api/agents/alternate-lines`. Those surfaces keep their own decision rules.

## Approve a market

Add a market to `PROVEN_MARKETS` only when its settled picks beat the bookmaker on
data that the model weight wasn't fitted on. Include that evidence in the pull
request. The entry records the tested weight, for example
`'basketball:turnovers': {modelWeight: 0.3}`.
