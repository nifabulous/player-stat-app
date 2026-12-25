# Backtest the player prop screen

`npm run backtest:props` picks players from stored NBA lines and grades the picks against box scores. It opens the
database read only.

## Run it

```sh
npm run backtest:props
npm run backtest:props -- --side under
npm run backtest:props -- --provider sportybet --picks
```

To read a database outside the checkout, set `PSL_DB` or pass `--db <path>`.

| Option | Default | Meaning |
|---|---|---|
| `--provider` | `stake-sportsbook` | The stored line provider. Only lines with both an Over and an Under price count. |
| `--side` | `over` | `over` or `under`. |
| `--per-game` | `2` | The most players to pick in one game. |
| `--lead-minutes` | `30` | The decision time, in minutes before tip-off. |
| `--max-age-hours` | `36` | The oldest price to accept, counted back from the decision time, not from `--lines-as-of`. |
| `--from`, `--to` | none | Limit games by tip-off time. |
| `--lines-as-of` | none | Ignore prices captured after this time. |
| `--include-late-imports` | off | Admit prices captured in time but stored after the decision time. |
| `--quotes` | by provider | `standalone` or `not-standalone`. |
| `--run` | none | Use one prediction run instead of the latest one at the decision time. |
| `--season` | `2026/27` | The season to read. |
| `--picks` | off | List each pick. |
| `--json` | off | Print JSON. |

## Which prices count

A price must be captured and stored by the decision time. A hand import after the game carries an earlier capture time,
so the report leaves it out, says how many it left out, and admits it only with `--include-late-imports`.

A run never mixes verified standalone prices with the others. It reads standalone prices for `sportybet` and SGM or
unspecified prices for every other provider, unless you pass `--quotes`, and the report names which. Stake prices are
not verified standalone, so read their ROI as indicative only.

## How the screen scores a line

The screen reads points, rebounds, assists, and their combined markets. A player qualifies when all of these hold:

- The forecast status is available, probable, or unknown, and the play probability is at least 0.9. Unknown means no
  injury report lists the player, which is the usual case, so it does not confirm that they play. A forecast without a
  recorded play probability does not qualify.
- The forecast expects at least 25 minutes.
- The forecast holds 10 recent games and estimates within 25% of their average.

Unders also skip players whose usage rises because a teammate is absent. The screen picks before it grades, so a pick
without a recorded box score counts as unsettled and not as a win or a loss.

The score is `0.4 * market + 0.3 * history + 0.3 * model`:

- `market` is the price with the bookmaker margin removed.
- `history` is `(hits + 5) / (decided + 10)`, where `hits` counts recent games that cleared the line and `decided`
  counts the last 10 games that did not land on it.
- `model` is the forecast probability of clearing the line.

On a whole-number line, an exact hit is a push, so all three probabilities describe a decided bet.

Tier A needs at least 28 minutes, with `model` at least 0.08 and `history` at least 0.05 above `market`. Tier B needs
the score at least 0.02 above `market` and `model` no lower than `market`. Tier C fills the remaining places.

## Read the results with care

- ROI is flat stake. A push returns the stake, so it counts in ROI but not in the hit rate. Voids count in neither.
- The screen has no demonstrated edge. Compare its picks with the `every screened line` row, not with 50%.
- Picks from one game move together, so the printed 95% intervals are too narrow.
- Results depend on the forecasts that existed at the decision time. A model code change can alter them without a
  change in `model_version`. On the December 10 slate, pinning one earlier run scores 8 of 26, and the default scores
  15 of 26.
- Storage retention can remove old prediction runs and repeated prices, so an old result might stop reproducing.

To reproduce the 8 of 26 result:

```sh
npm run backtest:props -- --from 2026-12-11T00:00:00.000Z --to 2026-12-11T04:00:00.000Z \
  --run 904e25cd-38db-4cae-94e5-989409c7e98b --lines-as-of 2026-12-10T17:42:45.650Z --picks
```
