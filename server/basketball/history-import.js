'use strict';

const {resolveBasketballCompetition} = require('./competitions');
const {
  resolveBasketballClubAndTeam,
  resolveBasketballPlayer,
} = require('./identity');
const {
  resolveGame,
} = require('../identity');
const {
  putGameSource,
  startImportRun,
  finishImportRun,
} = require('../canonical-store');
const {replaceBasketballPeriodScores} = require('./period-scores');

function runTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// A provider can add box score detail to a stored final that has no player lines,
// but only when it agrees with the stored teams and score.
function playerLineConflict(stored, incoming, homeTeamId, awayTeamId) {
  if (stored.homeTeamId !== homeTeamId || stored.awayTeamId !== awayTeamId) return 'team-mismatch';
  // Two missing scores are not agreement: there is nothing to verify the box score against.
  if (!Number.isFinite(incoming.homeScore) || !Number.isFinite(incoming.awayScore)) return 'score-mismatch';
  if (stored.homeScore !== incoming.homeScore || stored.awayScore !== incoming.awayScore) return 'score-mismatch';
  return null;
}

function importBasketballBatch(db, batch, {
  dryRun = false,
  refreshFinal = false,
  now = null,
  isolateGameErrors = false,
} = {}) {
  if (!batch || batch.sport !== 'basketball' || !Array.isArray(batch.teams) || !Array.isArray(batch.games)) {
    throw new Error('Normalized basketball batch with teams and games is required');
  }
  const competition = resolveBasketballCompetition(batch.league || 'NBA');
  const fetchedAt = batch.fetchedAt || now || new Date().toISOString();
  const runNow = now || fetchedAt;

  if (dryRun) {
    return {
      dryRun: true,
      league: competition.league,
      competitionId: competition.id,
      season: batch.season,
      provider: batch.provider,
      teamsSeen: batch.teams.length,
      fixturesSeen: batch.games.length,
      finalGamesSeen: batch.games.filter(g => g.status === 'final').length,
      canonicalGamesChanged: 0,
      playerLinesChanged: 0,
    };
  }

  const run = startImportRun(db, {
    season: batch.season,
    requestedSource: batch.provider,
    selectedSource: batch.provider,
    now: runNow,
    summary: {league: competition.league, competitionId: competition.id},
  });

  try {
    const counters = runTransaction(db, () => {
      const teamMap = new Map();
      for (const team of batch.teams) {
        const resolved = resolveBasketballClubAndTeam(db, {
          provider: batch.provider,
          providerTeamId: team.providerTeamId,
          season: batch.season,
          league: competition.league,
          name: team.name,
          sourceUrl: team.sourceUrl || null,
          observedTeamNames: batch.teams.map(observedTeam => observedTeam.name),
          now: runNow,
        });
        teamMap.set(String(team.providerTeamId), resolved);
      }

      const counts = {
        canonicalGamesChanged: 0,
        playerLinesChanged: 0,
        skippedFinalGames: 0,
        skippedIdentityGames: 0,
        quarantinedIdentityGames: 0,
        backfilledLineGames: 0,
      };
      let finalGamesSeen = 0;
      const gameErrors = [];
      const playerLineConflicts = [];

      const deleteLines = db.prepare('DELETE FROM player_game_lines WHERE game_id = ? AND provider = ?');
      const insertLine = db.prepare(`INSERT INTO player_game_lines
        (game_id, player_id, team_id, provider, played, availability_status, started, position, minutes, points, counts_json, rating, source_url, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const hasPlayerLines = db.prepare('SELECT 1 AS found FROM player_game_lines WHERE game_id = ? LIMIT 1');
      const carriesPlayerLines = game => game.status === 'final' && game.playerLines?.length > 0;

      const writeGameDetail = (game, gameId) => {
        if (game.periodScores) {
          replaceBasketballPeriodScores(db, {
            gameId,
            provider: batch.provider,
            periodScores: game.periodScores,
            updatedAt: fetchedAt,
            sourceUrl: game.sourceUrl || null,
            payload: game.periodScores,
          });
        }

        if (Array.isArray(game.playerLines) && game.playerLines.length > 0) {
          deleteLines.run(gameId, batch.provider);
        }
        for (const line of game.playerLines || []) {
          const lineTeam = teamMap.get(String(line.providerTeamId));
          if (!lineTeam) {
            throw new Error(`Player line ${line.providerPlayerId} references unknown team ${line.providerTeamId}`);
          }
          const resolvedPlayer = resolveBasketballPlayer(db, {
            provider: batch.provider,
            providerPlayerId: String(line.providerPlayerId),
            providerName: line.providerName,
            season: batch.season,
            league: competition.league,
            canonicalTeamId: lineTeam.teamId,
            clubId: lineTeam.clubId,
            birthDate: line.birthDate || null,
            observedAt: game.scheduledAt,
            knowledgeAt: fetchedAt,
            sourceUrl: line.sourceUrl || game.sourceUrl || null,
          });
          const minutes = typeof line.minutes === 'number' && Number.isFinite(line.minutes) ? line.minutes : null;
          const points = typeof line.points === 'number' && Number.isFinite(line.points) ? line.points : null;
          const hasPositiveParticipation = (minutes !== null && minutes > 0) || (points !== null && points > 0);
          const playedFlag = line.played === true
            ? 1
            : line.played === false
              ? 0
              : (game.status === 'final' && hasPositiveParticipation) ? 1 : 0;
          const availabilityStatus = line.availabilityStatus || (
            line.played === true
              ? 'played'
              : line.played === false
                ? 'did-not-play'
                : (game.status === 'final' && minutes === 0 && (points === 0 || points === null))
                  ? 'did-not-play'
                  : playedFlag === 1 ? 'played' : 'unknown'
          );
          insertLine.run(
            gameId,
            resolvedPlayer.id,
            lineTeam.teamId,
            batch.provider,
            playedFlag,
            availabilityStatus,
            line.started === true ? 1 : line.started === false ? 0 : null,
            line.rawPosition || null,
            minutes,
            points,
            JSON.stringify(line.counts || {}),
            line.rating ?? null,
            line.sourceUrl || game.sourceUrl || null,
            fetchedAt,
          );
          counts.playerLinesChanged += 1;
        }
      };

      const importGame = game => {
        const homeTeam = teamMap.get(String(game.homeProviderTeamId));
        const awayTeam = teamMap.get(String(game.awayProviderTeamId));
        if (!homeTeam || !awayTeam) {
          throw new Error(`Game ${game.providerGameId} references unknown provider team`);
        }
        const existingSource = db.prepare(`SELECT g.id AS gameId, g.status, g.selected_source AS selectedSource
          FROM game_sources gs JOIN games g ON g.id = gs.game_id
          WHERE gs.provider = ? AND gs.provider_game_id = ?`).get(batch.provider, String(game.providerGameId));
        if (homeTeam.teamId === awayTeam.teamId) {
          counts.skippedIdentityGames += 1;
          if (existingSource) {
            db.prepare("UPDATE game_sources SET status = 'cancelled', fetched_at = ? WHERE provider = ? AND provider_game_id = ?")
              .run(fetchedAt, batch.provider, String(game.providerGameId));
            const alternateSource = db.prepare(`SELECT provider, status, scheduled_at AS scheduledAt, home_score AS homeScore, away_score AS awayScore FROM game_sources
              WHERE game_id = ? AND provider <> ? AND status IN ('scheduled', 'live', 'final')
              ORDER BY CASE status WHEN 'final' THEN 0 WHEN 'live' THEN 1 ELSE 2 END, provider LIMIT 1`)
              .get(existingSource.gameId, batch.provider);
            if (!alternateSource) {
              db.prepare("UPDATE games SET status = 'cancelled', updated_at = ? WHERE id = ?").run(fetchedAt, existingSource.gameId);
              counts.quarantinedIdentityGames += 1;
            } else if (existingSource.selectedSource === batch.provider) {
              db.prepare(`UPDATE games SET status = ?, scheduled_at = ?, home_score = ?, away_score = ?, selected_source = ?, updated_at = ?
                WHERE id = ?`).run(
                alternateSource.status,
                alternateSource.scheduledAt,
                alternateSource.homeScore,
                alternateSource.awayScore,
                alternateSource.provider,
                fetchedAt,
                existingSource.gameId,
              );
            }
          }
          return;
        }

        const mayBackfillLines = existingSource && carriesPlayerLines(game) && !hasPlayerLines.get(existingSource.gameId);
        if (existingSource?.status === 'final' && !refreshFinal && !mayBackfillLines) {
          counts.skippedFinalGames += 1;
          return;
        }

        const resolvedGame = resolveGame(db, {
          league: competition.league,
          season: batch.season,
          scheduledAt: game.scheduledAt,
          homeTeamId: homeTeam.teamId,
          awayTeamId: awayTeam.teamId,
          provider: batch.provider,
          providerGameId: String(game.providerGameId),
        });
        const canonicalGame = db.prepare(`SELECT status, home_team_id AS homeTeamId, away_team_id AS awayTeamId,
          home_score AS homeScore, away_score AS awayScore FROM games WHERE id = ?`).get(resolvedGame.id);
        const canonicalIsFinal = canonicalGame?.status === 'final';
        const incomingHasScores = Number.isFinite(game.homeScore) && Number.isFinite(game.awayScore);
        const incomingIsDowngrade = canonicalIsFinal && (game.status !== 'final' || !incomingHasScores);
        if (!canonicalIsFinal && game.status === 'final' && !incomingHasScores) {
          throw new Error(`Final game ${game.providerGameId} is missing homeScore or awayScore`);
        }

        if (incomingIsDowngrade || (canonicalIsFinal && !refreshFinal)) {
          putGameSource(db, {
            gameId: resolvedGame.id,
            provider: batch.provider,
            providerGameId: String(game.providerGameId),
            importRunId: run.id,
            status: game.status,
            scheduledAt: game.scheduledAt,
            homeScore: game.homeScore ?? null,
            awayScore: game.awayScore ?? null,
            fetchedAt,
            payload: game.payload || game,
            sourceUrl: game.sourceUrl || null,
          });
          if (canonicalIsFinal && carriesPlayerLines(game) && !hasPlayerLines.get(resolvedGame.id)) {
            const reason = playerLineConflict(canonicalGame, game, homeTeam.teamId, awayTeam.teamId);
            if (!reason) {
              writeGameDetail(game, resolvedGame.id);
              counts.backfilledLineGames += 1;
              return;
            }
            playerLineConflicts.push({
              providerGameId: String(game.providerGameId),
              gameId: resolvedGame.id,
              reason,
              stored: {homeScore: canonicalGame.homeScore, awayScore: canonicalGame.awayScore},
              incoming: {homeScore: game.homeScore ?? null, awayScore: game.awayScore ?? null},
            });
          }
          counts.skippedFinalGames += 1;
          return;
        }

        db.prepare(`INSERT INTO games
          (id, sport, league, season, scheduled_at, status, home_team_id, away_team_id, home_score, away_score, selected_source, updated_at)
          VALUES (?, 'basketball', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            status = excluded.status,
            scheduled_at = excluded.scheduled_at,
            home_score = excluded.home_score,
            away_score = excluded.away_score,
            selected_source = excluded.selected_source,
            updated_at = excluded.updated_at`).run(
          resolvedGame.id,
          competition.league,
          batch.season,
          game.scheduledAt,
          game.status,
          homeTeam.teamId,
          awayTeam.teamId,
          game.homeScore ?? null,
          game.awayScore ?? null,
          batch.provider,
          fetchedAt,
        );
        counts.canonicalGamesChanged += 1;

        putGameSource(db, {
          gameId: resolvedGame.id,
          provider: batch.provider,
          providerGameId: String(game.providerGameId),
          importRunId: run.id,
          status: game.status,
          scheduledAt: game.scheduledAt,
          homeScore: game.homeScore ?? null,
          awayScore: game.awayScore ?? null,
          fetchedAt,
          payload: game.payload || game,
          sourceUrl: game.sourceUrl || null,
        });

        writeGameDetail(game, resolvedGame.id);
      };

      for (const game of batch.games) {
        if (game.status === 'final') finalGamesSeen += 1;
        if (!isolateGameErrors) {
          importGame(game);
          continue;
        }
        const countsBefore = {...counts};
        const conflictsBefore = playerLineConflicts.length;
        db.exec('SAVEPOINT basketball_game');
        try {
          importGame(game);
          db.exec('RELEASE basketball_game');
        } catch (error) {
          // SQLite ends the whole transaction on errors such as a full disk. No single game caused those.
          if (db.isTransaction === false) throw error;
          db.exec('ROLLBACK TO basketball_game; RELEASE basketball_game');
          Object.assign(counts, countsBefore);
          playerLineConflicts.length = conflictsBefore;
          gameErrors.push({providerGameId: String(game.providerGameId), error: error.message});
        }
      }

      return {
        fixturesSeen: batch.games.length,
        finalGamesSeen,
        ...counts,
        failedGames: gameErrors.length,
        gameErrors,
        playerLineConflicts,
      };
    });

    finishImportRun(db, run.id, {
      status: 'succeeded',
      finishedAt: runNow,
      counters: {...counters, warningCount: counters.failedGames + counters.playerLineConflicts.length},
      summary: {league: competition.league, competitionId: competition.id, skippedFinalGames: counters.skippedFinalGames, skippedIdentityGames: counters.skippedIdentityGames, quarantinedIdentityGames: counters.quarantinedIdentityGames, gameErrors: counters.gameErrors.slice(0, 20), playerLineConflicts: counters.playerLineConflicts.slice(0, 20)},
    });

    return {
      dryRun: false,
      runId: run.id,
      league: competition.league,
      competitionId: competition.id,
      season: batch.season,
      provider: batch.provider,
      ...counters,
    };
  } catch (error) {
    finishImportRun(db, run.id, {
      status: 'failed',
      finishedAt: runNow,
      summary: {league: competition.league, error: error.message},
    });
    throw error;
  }
}

module.exports = {
  importBasketballBatch,
};
