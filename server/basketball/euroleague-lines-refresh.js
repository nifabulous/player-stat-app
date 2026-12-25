'use strict';

const {fetchEuroLeagueBatch} = require('../providers/basketball/euroleague');
const {COMPETITIONS} = require('../providers/basketball/flashscore-results');
const {importBasketballBatch} = require('./history-import');

// Scheduled player-line import. Fetches box scores only for finals that still lack lines,
// and saves every good game even when another one fails.
async function runEuroLeagueLinesRefresh({db, env = process.env, now = new Date().toISOString(), fetchImpl = globalThis.fetch} = {}) {
  if (!db) throw new Error('db is required');
  const hasLines = db.prepare(`SELECT 1 AS found FROM game_sources gs JOIN player_game_lines pl ON pl.game_id = gs.game_id
    WHERE gs.provider = 'euroleague-api' AND gs.provider_game_id = ? LIMIT 1`);
  const batch = await fetchEuroLeagueBatch({
    season: env.PSL_BASKETBALL_RESULTS_SEASON || COMPETITIONS.euroleague.season,
    fetchImpl,
    now: () => new Date(now),
    // A "final" that has not tipped off yet is a provider error, not a result.
    gameFilter: game => game.status === 'final' && Date.parse(game.scheduledAt) <= Date.parse(now)
      && !hasLines.get(game.providerGameId),
    isolateBoxscoreErrors: true,
  });
  const imported = batch.games.length
    ? importBasketballBatch(db, batch, {now, isolateGameErrors: true})
    : {playerLinesChanged: 0, gameErrors: [], playerLineConflicts: []};
  const failedGames = [...batch.failedGames, ...imported.gameErrors]
    .map(({providerGameId, error}) => ({providerGameId, error}));
  const {playerLinesChanged, playerLineConflicts} = imported;
  return {
    status: failedGames.length || playerLineConflicts.length ? 'completed-with-warnings' : 'succeeded',
    playerLinesChanged,
    failedGames,
    playerLineConflicts,
  };
}

module.exports = {runEuroLeagueLinesRefresh};
