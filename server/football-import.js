'use strict';

// The one write path for football data. A source season is validated, linked, attached and written
// atomically. Import-run bookkeeping is deliberately outside that data transaction so failures remain
// visible without pretending that a partially written season can be resumed.

const {normalizeSeason, competitionId: lookupCompetitionId} = require('./football-normalize');
const {
  stamp, ensureCompetition, ensureSeason, refreshSeasonDates, resolve, mapSourceId, mapTeamAlias,
  resolveOrCreatePlayer,
} = require('./football-entities');
const {stageSourceMatch, attachSourceMatch, recomputeMatch, dedupeCanonicalMatches} = require('./football-match-linking');
const {linkSourceTeams} = require('./football-team-linking');
const {writeMatchTeamStats} = require('./football-team-stats');
const {loadTeamLinkOverrides} = require('./football-team-overrides');

const STAT_COLUMNS = Object.freeze([
  'goals', 'own_goals', 'assists', 'shots', 'shots_on_target', 'shots_outside_box', 'key_passes', 'passes',
  'passes_completed', 'tackles', 'interceptions', 'aerials_attempted', 'aerials_won', 'fouls', 'offsides',
  'yellow_cards', 'red_cards', 'xg', 'xa', 'shots_on_target_faced', 'xgot_faced', 'saves', 'rating',
]);
const STAT_SET = new Set(STAT_COLUMNS);
const ROLES = new Set(['starter', 'sub_used', 'sub_unused']);

function transaction(db, fn) {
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

function startRun(db, {source, competitionId = null, seasonLabel = null, now}) {
  const result = db.prepare(`INSERT INTO football_import_runs (source, competition_id, season_label, started_at, status)
    VALUES (?, ?, ?, ?, 'running')`).run(source, competitionId, seasonLabel, stamp(now));
  return Number(result.lastInsertRowid);
}

function finishRun(db, runId, {status, matchesWritten = 0, linesWritten = 0, lineupsWritten = 0,
  lastSourceMatchId = null, warnings = [], now}) {
  if (!['succeeded', 'failed', 'stopped'].includes(status)) throw new Error(`invalid final run status "${status}"`);
  db.prepare(`UPDATE football_import_runs SET finished_at = ?, status = ?, matches_written = ?, lines_written = ?,
      lineups_written = ?, last_source_match_id = ?, warnings_json = ? WHERE id = ?`)
    .run(stamp(now), status, matchesWritten, linesWritten, lineupsWritten, lastSourceMatchId, JSON.stringify(warnings), runId);
}

function teamFor(db, source, sourceTeamId) {
  const teamId = resolve(db, source, 'team', sourceTeamId);
  if (!teamId) throw new Error(`${source} team ${sourceTeamId} is not linked`);
  return teamId;
}

function validateStats(source, line) {
  const unknown = Object.keys(line.stats || {}).filter(key => !STAT_SET.has(key));
  if (unknown.length) throw new Error(`unknown football stat ${unknown.join(', ')} from ${source}`);
  if (!Number.isFinite(line.minutes) || line.minutes < 0) throw new Error(`${source} line for ${line.sourcePlayerId} has no valid minutes`);
}

// Missing stats stay NULL. This is intentionally not a truthiness check: measured zero is preserved.
function writeLines(db, {source, matchId, lines = [], now}) {
  for (const line of lines) {
    validateStats(source, line);
    teamFor(db, source, line.sourceTeamId);
  }
  db.prepare('DELETE FROM football_player_lines WHERE match_id = ? AND source = ?').run(matchId, source);
  const columns = ['match_id', 'source', 'source_player_id', 'player_id', 'source_team_id', 'team_id', 'position', 'minutes', 'age_days', ...STAT_COLUMNS];
  const insert = db.prepare(`INSERT INTO football_player_lines (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  for (const line of lines) {
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: line.sourcePlayerId, name: line.name,
      birthDate: line.birthDate ?? null, now});
    insert.run(matchId, source, String(line.sourcePlayerId), playerId, String(line.sourceTeamId),
      teamFor(db, source, line.sourceTeamId), line.position ?? null, line.minutes, line.ageDays ?? null,
      ...STAT_COLUMNS.map(key => line.stats?.[key] ?? null));
  }
  recomputeMatch(db, matchId);
  return lines.length;
}

function writeLineups(db, {source, matchId, lineups = [], now, observedAt = null}) {
  for (const entry of lineups) {
    if (!ROLES.has(entry.role)) throw new Error(`unknown lineup role "${entry.role}" from ${source}`);
    teamFor(db, source, entry.sourceTeamId);
  }
  db.prepare('DELETE FROM football_lineups WHERE match_id = ? AND source = ?').run(matchId, source);
  const insert = db.prepare(`INSERT INTO football_lineups (match_id, source, source_player_id, player_id, source_team_id, team_id, role)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const entry of lineups) {
    const playerId = resolveOrCreatePlayer(db, {source, sourcePlayerId: entry.sourcePlayerId, name: entry.name,
      birthDate: entry.birthDate ?? null, now});
    insert.run(matchId, source, String(entry.sourcePlayerId), playerId, String(entry.sourceTeamId),
      teamFor(db, source, entry.sourceTeamId), entry.role);
  }
  db.prepare('UPDATE football_matches SET lineups_observed_at = ? WHERE id = ?').run(observedAt, matchId);
  recomputeMatch(db, matchId);
  return lineups.length;
}

// Reviewer decisions use another already-linked source id as the target. A competition-scoped alias is
// also recorded when the importer knows the competition, so the decision remains safe across competitions.
function applyTeamLinkOverrides(db, overrides = [], now, competitionId = null) {
  for (const override of overrides) {
    const entityId = resolve(db, override.sameAs.source, 'team', override.sameAs.sourceTeamId);
    if (!entityId) throw new Error(`override target ${override.sameAs.source} team ${override.sameAs.sourceTeamId} is not linked`);
    mapSourceId(db, {source: override.source, kind: 'team', sourceId: override.sourceTeamId,
      entityId, confidence: 'manual', now});
    if (competitionId) mapTeamAlias(db, {competitionId, source: override.source, sourceTeamId: override.sourceTeamId,
      entityTeamId: entityId, confidence: 'manual', now});
  }
}

// Persisted decisions apply only to teams in this import, and only when they are safe: the target must exist here
// (a database without that club simply has nothing to link to) and the source team must not already be linked to a
// different entity, because remapping it would orphan matches already written. Anything skipped is reported.
function applicablePersistedOverrides(db, source, matches, persisted) {
  const inInput = new Set(matches.flatMap(match => [String(match.home.sourceTeamId), String(match.away.sourceTeamId)]));
  const applicable = [];
  const skipped = [];
  for (const override of persisted.filter(item => item.source === source && inInput.has(item.sourceTeamId))) {
    const target = resolve(db, override.sameAs.source, 'team', override.sameAs.sourceTeamId);
    const current = resolve(db, source, 'team', override.sourceTeamId);
    if (!target) skipped.push({sourceTeamId: override.sourceTeamId, reason: 'target-not-linked'});
    else if (current && current !== target) skipped.push({sourceTeamId: override.sourceTeamId, reason: 'already-linked-to-another-team'});
    else applicable.push(override);
  }
  return {applicable, skipped};
}

function validateMatch(match, source) {
  for (const key of ['sourceMatchId', 'date', 'status']) {
    if (match[key] === undefined || match[key] === null || match[key] === '') throw new Error(`${source} match is missing ${key}`);
  }
  for (const side of ['home', 'away']) {
    if (!match[side] || !match[side].sourceTeamId || !match[side].name) throw new Error(`${source} match ${match.sourceMatchId} is missing its ${side} team`);
  }
}

function importSourceSeason(db, input, {now = () => new Date().toISOString(), persistedTeamOverrides = undefined} = {}) {
  const {source, matches} = input || {};
  if (!source || !Array.isArray(matches)) throw new Error('importSourceSeason needs a source and a matches array');
  matches.forEach(match => validateMatch(match, source));
  const competitionKey = lookupCompetitionId(input.competition);
  const normalized = normalizeSeason({source, competitionId: competitionKey, label: input.seasonLabel});
  const runId = startRun(db, {source, competitionId: competitionKey, seasonLabel: normalized.label, now});
  try {
    const result = transaction(db, () => {
      const competition = ensureCompetition(db, input.competition);
      const seasonId = ensureSeason(db, {competitionId: competition.id, label: normalized.label, format: normalized.format});
      const persisted = applicablePersistedOverrides(db, source, matches, persistedTeamOverrides ?? loadTeamLinkOverrides());
      applyTeamLinkOverrides(db, [...(input.teamLinkOverrides || []), ...persisted.applicable], now, competition.id);
      for (const match of matches) {
        stageSourceMatch(db, {
          source, sourceMatchId: match.sourceMatchId, seasonId, seasonLabel: String(input.seasonLabel), matchDate: match.date,
          kickoffTime: match.kickoffTime, homeSourceTeamId: match.home.sourceTeamId, awaySourceTeamId: match.away.sourceTeamId,
          homeName: match.home.name, awayName: match.away.name, neutralVenue: match.neutralVenue,
          homeScore: match.home.score, awayScore: match.away.score, status: match.status, sourceUrl: match.sourceUrl,
        });
      }
      const teams = linkSourceTeams(db, {source, seasonId, country: competition.country, now,
        allowExactCountrylessAliases: Boolean(input.allowExactCountrylessAliases)});
      const held = [];
      let matchesWritten = 0;
      let linesWritten = 0;
      let lineupsWritten = 0;
      for (const match of matches) {
        const attached = attachSourceMatch(db, {source, sourceMatchId: match.sourceMatchId, resultObservedAt: match.resultObservedAt ?? null});
        if (attached.held) {
          held.push({sourceMatchId: match.sourceMatchId, reason: attached.reason});
          continue;
        }
        matchesWritten += 1;
        if (match.lines) linesWritten += writeLines(db, {source, matchId: attached.matchId, lines: match.lines, now});
        if (match.teamStats) {
          const canonical = db.prepare('SELECT home_team_id AS homeTeamId, away_team_id AS awayTeamId FROM football_matches WHERE id = ?').get(attached.matchId);
          if (canonical) {
            writeMatchTeamStats(db, {
              matchId: attached.matchId,
              homeTeamId: canonical.homeTeamId,
              awayTeamId: canonical.awayTeamId,
              source,
              teamStats: match.teamStats,
            });
          }
        }
        if (match.lineups) lineupsWritten += writeLineups(db, {
          source, matchId: attached.matchId, lineups: match.lineups, now,
          // Only a provider-captured timestamp can support point-in-time confirmation.
          // Historical imports without one remain usable as lineup history but are not
          // presented as a newly observed team sheet.
          observedAt: match.lineupsObservedAt ?? null,
        });
      }
      const dedupe = dedupeCanonicalMatches(db, {seasonId});
      refreshSeasonDates(db, seasonId);
      return {seasonId, competitionId: competition.id, seasonLabel: normalized.label, matchesWritten, linesWritten,
        lineupsWritten, held, teamReview: teams.review, dedupe, skippedTeamOverrides: persisted.skipped};
    });
    finishRun(db, runId, {...result, status: 'succeeded', lastSourceMatchId: matches.at(-1)?.sourceMatchId ?? null, now});
    return {...result, runId};
  } catch (error) {
    finishRun(db, runId, {status: 'failed', warnings: [error.message], now});
    throw error;
  }
}

module.exports = {STAT_COLUMNS, transaction, startRun, finishRun, writeLines, writeLineups, applyTeamLinkOverrides, importSourceSeason};
