# Test fixtures

- `golden.json` is a snapshot of the sample league's player data, taken from the page before the backend existed.
  The tests check that the server produces the same counts, opponent splits, forms and trends from the same generator.
- `api-football.json` and `api-nba.json` are hand-written examples built from the providers' published response shapes.
  They are not captured from the live APIs. They test the mapping from provider fields to stored counts.
  Replace them with real responses once a key is set and a sync has run: save a response with `curl` and check the
  mapping again.
