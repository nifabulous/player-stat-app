'use strict';

/* Pure model for the player drawer: form windows, forecast joining, accuracy, opponent wording and
   bookmaker price summaries. No DOM and no fetching. Plan: docs/superpowers/plans/2026-12-22-ui-05-player-drawer.md */
(function exposeDrawerModel(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLDrawerModel = api;
})(typeof window === 'object' ? window : null, function factory() {
  const WINDOWS = Object.freeze([5, 10, 20]);
  const num = value => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
  const time = iso => Date.parse(iso);
  const appeared = game => game?.played !== false && num(game?.minutes) !== null;

  const byTime = games => [...(Array.isArray(games) ? games : [])].filter(game => Number.isFinite(time(game.scheduledAt))).sort((a, b) => time(a.scheduledAt) - time(b.scheduledAt));

  // The last `count` games the player appeared in, oldest first.
  function recentGames(games, count) {
    return byTime(games).filter(appeared).slice(-count).map(game => ({
      gameId: game.gameId,
      scheduledAt: game.scheduledAt,
      opponent: game.opponent?.name || null,
      minutes: num(game.minutes),
      tpm: num(game.counts?.tpm),
      tpa: num(game.counts?.tpa),
    }));
  }

  // Games skipped inside the span of the window, so the reader knows the sample has gaps.
  function didNotPlayCount(games, count) {
    const ordered = byTime(games);
    const kept = recentGames(ordered, count);
    if (!kept.length) return 0;
    const from = time(kept[0].scheduledAt);
    return ordered.filter(game => time(game.scheduledAt) >= from && !appeared(game)).length;
  }

  const mean = values => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
  const round = value => (value === null ? null : Math.round(value * 1000) / 1000);

  function averages(rows) {
    const pick = key => rows.map(row => row[key]).filter(value => value !== null && value !== undefined);
    const shot = rows.filter(row => row.tpm !== null && row.tpa !== null);
    const made = shot.reduce((sum, row) => sum + row.tpm, 0);
    const attempts = shot.reduce((sum, row) => sum + row.tpa, 0);
    return {games: rows.length, minutes: round(mean(pick('minutes'))), tpm: round(mean(pick('tpm'))), tpa: round(mean(pick('tpa'))), rate: attempts ? round(made / attempts) : null};
  }

  // The latest forecast made before tip-off, per game. Both when it was written and the data cutoff it used
  // must precede tip-off, so a forecast written afterwards cannot slip in on an earlier cutoff.
  function joinForecasts(rows, history) {
    const best = new Map();
    for (const item of Array.isArray(history) ? history : []) {
      const start = time(item.scheduledAt);
      const made = time(item.generatedAt);
      const cutoff = time(item.cutoffAt);
      if (!Number.isFinite(start) || !(made < start) || !(cutoff < start)) continue;
      const current = best.get(item.gameId);
      if (!current || made > current.made) best.set(item.gameId, {made, value: num(item.forecast?.threes?.estimate)});
    }
    return rows.map(row => ({...row, forecast: best.get(row.gameId)?.value ?? null}));
  }

  function forecastAccuracy(rows) {
    const misses = rows.filter(row => row.tpm !== null && row.forecast !== null && row.forecast !== undefined).map(row => Math.abs(row.tpm - row.forecast));
    return {games: misses.length, averageMiss: misses.length ? round(mean(misses)) : null};
  }

  function opponentText(factor, opponent) {
    const value = num(factor);
    if (value === null || !opponent) return 'n/a';
    const percent = Math.round(Math.abs(value - 1) * 100);
    if (percent < 2) return `${opponent} allow about an average number of three-point attempts`;
    return `${opponent} allow ${percent}% ${value > 1 ? 'more' : 'fewer'} three-point attempts than average`;
  }

  const isTwoWay = row => num(row.overOdds) !== null && num(row.underOdds) !== null;
  const isAlternate = row => row.selection === 'over' && num(row.odds) !== null;

  /* One entry per bookmaker and product: the current two-way line, the first one seen, and the latest
     price of each alternate milestone. Same game multi prices are never mixed in. Only captures made before
     tip-off are used, so an in-play or postgame price never sits beside a pregame projection. */
  function marketSummary(rows, tipoff) {
    const start = time(tipoff);
    if (!Number.isFinite(start)) return [];
    const books = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || row.product === 'sgm' || !(time(row.capturedAt) < start) || num(row.line) === null) continue;
      const key = `${row.provider}|${row.product}`;
      if (!books.has(key)) books.set(key, {provider: row.provider, product: row.product, two: [], alternates: new Map()});
      const book = books.get(key);
      if (isTwoWay(row)) book.two.push(row);
      else if (isAlternate(row)) {
        const known = book.alternates.get(row.line);
        if (!known || time(row.capturedAt) >= time(known.capturedAt)) book.alternates.set(row.line, row);
      }
    }
    const describe = row => (row ? {line: num(row.line), over: num(row.overOdds), under: num(row.underOdds), capturedAt: row.capturedAt, fresh: row.isFresh !== false} : null);
    return [...books.values()].map(book => {
      const ordered = [...book.two].sort((a, b) => time(a.capturedAt) - time(b.capturedAt));
      const ladder = [...book.alternates.values()].sort((a, b) => a.line - b.line).map(row => ({threshold: Math.floor(num(row.line)) + 1, odds: num(row.odds)}));
      return {provider: book.provider, product: book.product, opened: describe(ordered[0]), main: describe(ordered.at(-1)), ladder};
    }).filter(book => book.main || book.ladder.length).sort((a, b) => a.provider.localeCompare(b.provider) || a.product.localeCompare(b.product));
  }

  // A readable axis maximum: the next even number at or above the largest value, never below 2.
  function niceMax(values) {
    const top = Math.max(2, ...values.map(value => num(value) ?? 0));
    return Math.ceil(top / 2) * 2;
  }

  return {WINDOWS, recentGames, didNotPlayCount, averages, joinForecasts, forecastAccuracy, opponentText, marketSummary, niceMax};
});
