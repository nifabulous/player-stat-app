# Paired over/under research

Run from the repository root with Python 3.10+ and NumPy.

    python3 ml/market_stacking.py --sport basketball --db data/app.db
    python3 ml/market_stacking.py --sport basketball --probability blended
    python3 ml/market_stacking.py --sport football --market goal_kicks_total --input frozen.jsonl
    python3 -m unittest ml.test_market_stacking
    node server/run-football-calibration-benchmark.js --db data/app.db --out report.json --markdown report.md

Basketball reads saved NBA player forecast snapshots and verifies quote identity against SQLite in read-only mode. Football takes paired frozen observations supplied by the football pipeline. The evaluator never recreates a historical forecast with today's model. Use one competition, product, bookmaker and model specification per release evaluation. Use a separate run for each prespecified market group.

## Input

Supply one JSON object per observation. Example with synthetic data:

    {"sport":"football","event":"fixture-1","entity":"match","market":"goal_kicks_total","source":"book-a","product":"standalone","line":9.5,"over":1.92,"under":1.86,"raw":0.54,"blended":0.51,"actual":11,"captured":"2026-12-01T10:00:00Z","imported":"2026-12-01T10:01:00Z","cutoff":"2026-12-01T10:02:00Z","generated":"2026-12-01T10:03:00Z","start":"2026-12-01T11:00:00Z","settled":"2026-12-01T14:00:00Z"}

Use stable event and entity IDs. Source must identify the bookmaker and feed. Product distinguishes standalone and SGM. Both decimal odds must be from one snapshot. Use the actual observation and ingestion times, a pregame cutoff, the actual forecast creation time, event start and the time the result became available, all timezone-aware. Set actual to null for a void. Raw is the pre-blend over probability. Blended is a separate optional over probability. Supply all priced lines before any recommendation filter. Only complementary two-way half lines qualify. A missing raw forecast never falls back to a blended one.

## Reading the output

The first eligible forecast per event/entity/market/line/source/product is used. Ties retain input order. We fit logit(outcome) with the market logit alone and jointly with the model logit, without an intercept. This is the symmetric both-sides specification. Each over appears once because its under gives the same likelihood. Probabilities are clipped to [0.0001, 0.9999] for numerical stability. The power method solves q_over^k + q_under^k = 1 for each pair of reciprocal odds. Two-outcome Shin uses the additive formula.

The forward test trains on prior UTC event days with outcomes known before the first forecast of each test day. Singular or unfit folds are reported. EqualMarkets gives each event/entity/market total weight one across its lines. Day clustering groups all games on a UTC date. Use one consistent day convention, especially for slates spanning midnight. The confidence bound uses the lower endpoint of a two-sided 95% interval with a conservative t critical value for 29 degrees of freedom.

The automatic review flag uses the prespecified power de-vig benchmark (`PRIMARY_DEVIG` in `market_stacking.py`), raw forecasts, 30 event days, at least 20 usable forward days, positive lower bounds and lower forward log loss than both market baselines at both weightings. Review is for manual examination only. Also inspect day concentration, same-product closing-price coverage and performance on untouched future dates. Do not choose the best margin method retrospectively for promotion. The evaluator changes no production weights.

With 30 or more event days each fit also reports a one-sided day-clustered p-value for a positive model coefficient (`oneSidedPValue`). `audit_subgroups` evaluates every market, source, product, competition and model version group separately and applies Holm-Bonferroni correction across them; those groups are exploratory. A pre-registered test may pool competitions within one market, source, product and model version (`audit(..., pooled=("competition",))`, or `--pool competition` on the command line); rows must still name their competition, and day clustering covers what one day's matches share. Nothing else can be pooled. For football, `ml/football_calibration_benchmark.py` runs the same audit per group, keeps the pre-registered primary test in `ml/football_primary_test.json` (currently pooled across competitions) outside the Holm family, and `server/run-football-calibration-benchmark.js` exports and benchmarks in one step.
