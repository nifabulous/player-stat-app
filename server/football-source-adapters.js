'use strict';

// Adapters at the provider boundary. Providers may keep their capture-friendly shape, but all
// writes after the football cutover go through the canonical source-season importer.

const {competitionId: lookupCompetitionId, normalizeSeason} = require('./football-normalize');

function canonicalStats(counts = {}) {
  const value = key => counts[key] === undefined ? null : counts[key];
  const scaled = key => value(key) === null ? null : Number(value(key)) / 10;
  return {
    goals: value('g'), own_goals: value('og'), assists: value('a'), shots: value('sh'), shots_on_target: value('sot'),
    shots_outside_box: value('sob'), key_passes: value('kp'), passes: value('pa'), passes_completed: value('pcomp'),
    tackles: value('tk'), interceptions: value('ic'), aerials_attempted: value('awatt'), aerials_won: value('awon'),
    fouls: value('fo'), offsides: value('off'), yellow_cards: value('yc'), red_cards: value('rc'),
    // Flashscore's sotf is expected goals on target faced, not shots on target faced.
    xg: scaled('xgT'), xa: scaled('xaT'), shots_on_target_faced: null, xgot_faced: value('sotf'), saves: value('sv'), rating: null,
  };
}

function canonicalFlashscoreInput(input) {
  if (!input || input.sport !== 'football' || !Array.isArray(input.matches)) throw new Error('invalid Flashscore football input');
  const teams = new Map((input.teams || []).map(team => [String(team.id), team.name]));
  return {
    source: 'flashscore', competition: input.competition, seasonLabel: input.season,
    matches: input.matches.map(match => {
      const [homeId, awayId] = match.teams.map(String);
      return {
        sourceMatchId: String(match.id || '').replace(/^flashscore-football-match-/, ''), date: match.date,
        kickoffTime: match.kickoffTime,
        status: match.status || (match.score ? 'finished' : 'scheduled'), sourceUrl: match.sourceUrl,
        home: {sourceTeamId: homeId, name: teams.get(homeId) || homeId, score: match.score?.home},
        away: {sourceTeamId: awayId, name: teams.get(awayId) || awayId, score: match.score?.away},
        lines: (match.lines || []).map(line => ({
          sourcePlayerId: String(line.playerId), sourceTeamId: String(line.teamId), name: line.name,
          position: line.pos, minutes: Number(line.counts?.min ?? 0), stats: {...canonicalStats(line.counts), rating: line.rating ?? null},
        })),
        ...(match.teamStats ? {teamStats: match.teamStats} : {}),
        ...(match.resultObservedAt ? {resultObservedAt: match.resultObservedAt} : {}),
        ...(Array.isArray(match.lineups) ? {
          lineups: match.lineups.map(lineup => ({
            sourcePlayerId: String(lineup.sourcePlayerId), sourceTeamId: String(lineup.sourceTeamId),
            name: lineup.name, role: lineup.role,
          })),
          lineupsObservedAt: match.lineupsObservedAt || null,
        } : {}),
      };
    }),
  };
}

function legacyCounts(row) {
  const scaled = value => value === null || value === undefined ? null : Number(value) * 10;
  return {
    apps: 1, min: row.minutes, sh: row.shots, sot: row.shotsOnTarget, sob: row.shotsOutsideBox,
    g: row.goals, og: row.ownGoals, a: row.assists, kp: row.keyPasses, pa: row.passes,
    pcomp: row.passesCompleted, tk: row.tackles, ic: row.interceptions, awatt: row.aerialsAttempted,
    awon: row.aerialsWon, fo: row.fouls, off: row.offsides, yc: row.yellowCards, rc: row.redCards,
    xgT: scaled(row.xg), xaT: scaled(row.xa), sotf: row.xgotFaced ?? row.shotsOnTargetFaced, sv: row.saves,
  };
}

function readFlashscoreExistingMatches(db, {competition, season} = {}) {
  const hasCanonical = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'football_source_matches'").get();
  if (!hasCanonical) return [];
  const competitionKey = lookupCompetitionId(competition);
  const normalized = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: season});
  const seasonRow = db.prepare('SELECT id FROM football_seasons WHERE competition_id = ? AND label = ?').get(competitionKey, normalized.label);
  if (!seasonRow) return [];
  const matches = db.prepare(`SELECT sm.source_match_id AS sourceMatchId, sm.match_date AS date,
      sm.home_source_team_id AS homeId, sm.away_source_team_id AS awayId,
      sm.home_source_team_name AS homeName, sm.away_source_team_name AS awayName,
      sm.home_score AS homeScore, sm.away_score AS awayScore, sm.status, sm.source_url AS sourceUrl
    FROM football_source_matches sm WHERE sm.source = 'flashscore' AND sm.season_id = ? ORDER BY sm.match_date`).all(seasonRow.id);
  const lines = db.prepare(`SELECT l.match_id AS matchId, l.source_player_id AS playerId, l.source_team_id AS teamId,
      p.display_name AS name, l.position AS pos, l.minutes, l.rating, l.goals, l.own_goals AS ownGoals, l.assists,
      l.shots, l.shots_on_target AS shotsOnTarget, l.shots_outside_box AS shotsOutsideBox, l.key_passes AS keyPasses,
      l.passes, l.passes_completed AS passesCompleted, l.tackles, l.interceptions, l.xgot_faced AS xgotFaced,
      l.aerials_attempted AS aerialsAttempted, l.aerials_won AS aerialsWon, l.fouls, l.offsides,
      l.yellow_cards AS yellowCards, l.red_cards AS redCards, l.xg, l.xa, l.shots_on_target_faced AS shotsOnTargetFaced, l.saves,
      sm.source_match_id AS sourceMatchId
    FROM football_player_lines l JOIN football_players p ON p.id = l.player_id
      JOIN football_source_matches sm ON sm.match_id = l.match_id AND sm.source = l.source
    WHERE l.source = 'flashscore' AND sm.season_id = ?`).all(seasonRow.id);
  const byMatch = new Map();
  for (const row of lines) {
    if (!byMatch.has(row.sourceMatchId)) byMatch.set(row.sourceMatchId, []);
    byMatch.get(row.sourceMatchId).push({playerId: row.playerId, name: row.name, teamId: row.teamId, pos: row.pos,
      rating: row.rating, counts: legacyCounts(row)});
  }
  return matches.map(match => ({
    id: `flashscore-football-match-${match.sourceMatchId}`, date: match.date, teams: [match.homeId, match.awayId],
    lines: byMatch.get(match.sourceMatchId) || [], status: match.status,
    score: match.homeScore === null || match.awayScore === null ? undefined : {home: match.homeScore, away: match.awayScore},
    sourceUrl: match.sourceUrl,
    _teams: [{id: match.homeId, name: match.homeName}, {id: match.awayId, name: match.awayName}],
  }));
}

// Seasons other than the current one that still hold a fixture whose date has passed: the season page rolled over before
// those results were read. Bounded, so a fixture that was called off stops being asked about.
function readFlashscoreOverdueSeasons(db, {competition, currentSeason, today, windowDays = 60} = {}) {
  const hasCanonical = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'football_source_matches'").get();
  if (!hasCanonical) return [];
  const competitionKey = lookupCompetitionId(competition);
  const current = normalizeSeason({source: 'flashscore', competitionId: competitionKey, label: currentSeason}).label;
  const day = offset => new Date(Date.parse(today) - offset * 86400000).toISOString().slice(0, 10);
  return db.prepare(`SELECT DISTINCT s.label FROM football_source_matches sm JOIN football_seasons s ON s.id = sm.season_id
    WHERE sm.source = 'flashscore' AND s.competition_id = ? AND s.label <> ? AND sm.status = 'scheduled'
      AND sm.match_date < ? AND sm.match_date >= ? ORDER BY s.label`)
    .all(competitionKey, current, day(0), day(windowDays)).map(row => row.label);
}

module.exports = {canonicalStats, canonicalFlashscoreInput, readFlashscoreExistingMatches, readFlashscoreOverdueSeasons};
