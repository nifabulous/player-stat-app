'use strict';

// Team goal kick forecasts for the over/under markets. The model is deliberately simple and data driven:
// a team's expected goal kicks are the competition's home or away average, scaled by how many goal kicks the team
// takes (its own tendency) and how many its opponents take against it (how much that team forces the other side to
// restart), each shrunk toward the competition mean. Dispersion is estimated from the same data, never assumed.
// Goal kicks are only carried by the provider from the 2026/27 season, so the forecast refuses to run until enough
// matches exist, and says why.

const {competitionId: lookupCompetitionId} = require('./football-normalize');
const {optionalColumns} = require('./football-team-stats');
const {MS, KICKOFF_OR_END_OF_DAY} = require('./football-sql-time');
const {memoByDbVersion} = require('./read-cache');

const MIN_COMPETITION_MATCHES = 40;
const MIN_TEAM_MATCHES = 3;
const PRIOR_MATCHES = 5;
const MIN_DISPERSION = 3;
const MAX_DISPERSION = 200;

// Only league matches are forecast and settled. The provider's match figures may include extra time and the
// bookmaker's regular-time rule for this market is not verified, so cups and international fixtures are excluded.
function goalKickCompetitionSupported(kind) {
  return kind === 'league';
}

function unavailable(reason, detail = {}) {
  return {available: false, reason, ...detail};
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

// Negative binomial size from the sample mean and variance (method of moments). A variance at or below the mean
// means no overdispersion, which a large size approximates (Poisson).
function dispersion(values) {
  const m = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - m) ** 2, 0) / Math.max(1, values.length - 1);
  if (variance <= m) return MAX_DISPERSION;
  return Math.min(MAX_DISPERSION, Math.max(MIN_DISPERSION, (m * m) / (variance - m)));
}

// Every finished match of the competition with both teams' goal kicks stored, with its times in comparable form.
// A forecast is made for each quote, so the scan is shared and each forecast applies only its own time limits.
function goalKickMatches(db, competitionId) {
  return memoByDbVersion(db, `goal-kick-matches|${competitionId}`, () => db.prepare(`SELECT m.id AS matchId, m.home_team_id AS homeTeamId, m.away_team_id AS awayTeamId,
      hs.goal_kicks AS homeKicks, aws.goal_kicks AS awayKicks,
      ${MS('hs.goal_kicks_captured_at')} AS homeCapturedAt, ${MS('aws.goal_kicks_captured_at')} AS awayCapturedAt,
      m.result_observed_at AS rawObservedAt, ${MS('m.result_observed_at')} AS observedAt, ${MS(KICKOFF_OR_END_OF_DAY)} AS kickoffAt
    FROM football_matches m
    JOIN football_seasons s ON s.id = m.season_id
    JOIN football_match_team_stats hs ON hs.match_id = m.id AND hs.team_id = m.home_team_id AND hs.source = 'flashscore'
    JOIN football_match_team_stats aws ON aws.match_id = m.id AND aws.team_id = m.away_team_id AND aws.source = 'flashscore'
    WHERE s.competition_id = ? AND m.status = 'finished'
      AND hs.goal_kicks IS NOT NULL AND aws.goal_kicks IS NOT NULL`).all(competitionId));
}

// Matches known to the system by the cutoff that kicked off before it. The fixture being forecast is never part of its
// own history. A time that SQLite cannot read is null and fails every comparison.
function goalKickHistory(db, competitionId, {cutoffAt, kickoffBefore, excludeMatchId}) {
  const limits = db.prepare(`SELECT ${MS('?')} AS cutoff, ${MS('?')} AS kickoff`).get(cutoffAt, kickoffBefore);
  if (limits.cutoff === null || limits.kickoff === null) return [];
  const byCutoff = value => value !== null && value <= limits.cutoff;
  return goalKickMatches(db, competitionId).filter(row => byCutoff(row.homeCapturedAt) && byCutoff(row.awayCapturedAt)
    && (row.rawObservedAt === null || byCutoff(row.observedAt))
    && row.kickoffAt !== null && row.kickoffAt < limits.kickoff
    && row.matchId !== (excludeMatchId ?? ''));
}

function forecastGoalKicks(db, match, {cutoffAt}) {
  const columns = optionalColumns(db);
  if (!columns.includes('goal_kicks') || !columns.includes('goal_kicks_captured_at')) return unavailable('no-goal-kick-columns');
  let competitionId;
  try { competitionId = lookupCompetitionId(match.competition); } catch { return unavailable('unknown-competition'); }
  // History must precede both the cutoff and the fixture itself, so a quote taken after kickoff cannot see the result.
  const kind = db.prepare('SELECT kind FROM football_competitions WHERE id = ?').get(competitionId)?.kind;
  if (!goalKickCompetitionSupported(kind)) return unavailable('competition-kind-unverified', {kind: kind ?? null});
  // Capture and observation times are bounded by the cutoff; the matches themselves by the earlier of cutoff and kickoff.
  const kickoffMs = Date.parse(match.kickoffTime || '');
  const kickoffBefore = Number.isFinite(kickoffMs) && kickoffMs < Date.parse(cutoffAt) ? new Date(kickoffMs).toISOString() : cutoffAt;
  const rows = goalKickHistory(db, competitionId, {cutoffAt, kickoffBefore, excludeMatchId: match.id});
  if (rows.length < MIN_COMPETITION_MATCHES) return unavailable('competition-sample', {matches: rows.length, needed: MIN_COMPETITION_MATCHES});

  const teams = new Map();
  const add = (teamId, own, against) => {
    const entry = teams.get(teamId) || {n: 0, own: 0, against: 0};
    entry.n += 1; entry.own += own; entry.against += against;
    teams.set(teamId, entry);
  };
  for (const row of rows) {
    add(row.homeTeamId, row.homeKicks, row.awayKicks);
    add(row.awayTeamId, row.awayKicks, row.homeKicks);
  }
  const home = teams.get(match.homeTeamId);
  const away = teams.get(match.awayTeamId);
  if (!home || home.n < MIN_TEAM_MATCHES || !away || away.n < MIN_TEAM_MATCHES) {
    return unavailable('team-sample', {home: home?.n || 0, away: away?.n || 0, needed: MIN_TEAM_MATCHES});
  }

  const homeMean = mean(rows.map(row => row.homeKicks));
  const awayMean = mean(rows.map(row => row.awayKicks));
  const overall = (homeMean + awayMean) / 2;
  if (!(overall > 0)) return unavailable('no-goal-kicks');
  const ratio = (sum, n) => (sum + PRIOR_MATCHES * overall) / (n + PRIOR_MATCHES) / overall;
  const expectedHome = homeMean * ratio(home.own, home.n) * ratio(away.against, away.n);
  const expectedAway = awayMean * ratio(away.own, away.n) * ratio(home.against, home.n);
  return {
    available: true,
    home: expectedHome, away: expectedAway, total: expectedHome + expectedAway,
    teamDispersion: dispersion(rows.flatMap(row => [row.homeKicks, row.awayKicks])),
    totalDispersion: dispersion(rows.map(row => row.homeKicks + row.awayKicks)),
    sample: {matches: rows.length, homeTeamMatches: home.n, awayTeamMatches: away.n},
  };
}

module.exports = {forecastGoalKicks, goalKickCompetitionSupported, MIN_COMPETITION_MATCHES, MIN_TEAM_MATCHES};
