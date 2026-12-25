'use strict';

const crypto = require('node:crypto');

const {normalizePersonName} = require('../identity');
const {getTeamAlias, putTeamAlias, getPlayerAlias, putPlayerAlias} = require('../canonical-store');
const {resolveBasketballCompetition} = require('./competitions');
const {normalizeTeamName, schoolMatchOptions, teamNamesMatch} = require('./team-matching');
const {reviewedTeamName} = require('./reviewed-team-names');

function hasTable(db, tableName) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(tableName));
}

function normalizeClubName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(bc|bk|kk|cb|fc|ac|as|sc|sk|cd|ud|sd|rc|club|basket|basketball|baloncesto|pallacanestro)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function resolveBasketballClubAndTeam(db, {
  provider,
  providerTeamId,
  season,
  league = 'NBA',
  name: providerName,
  country = null,
  sourceUrl = null,
  observedTeamNames = [],
  now = new Date().toISOString(),
}) {
  const competition = resolveBasketballCompetition(league);
  const name = reviewedTeamName(competition.league, providerName);
  const matchOptions = schoolMatchOptions(competition.league);
  const alias = getTeamAlias(db, provider, providerTeamId, season);

  let teamId = alias?.canonicalTeamId || null;
  let teamCreated = false;
  let resolution = alias ? 'provider-id' : 'club-normalized';

  if (!teamId) {
    const exact = db.prepare(
      'SELECT id FROM canonical_teams WHERE sport = ? AND league = ? AND lower(name) = lower(?)',
    ).all('basketball', competition.league, name);
    const variants = exact.length === 0
      ? db.prepare('SELECT id, name FROM canonical_teams WHERE sport = ? AND league = ?')
        .all('basketball', competition.league)
        .filter(team => {
          const siblingShortNames = observedTeamNames.filter(observedName => {
            if (observedName === name) return false;
            const siblingTokens = normalizeTeamName(observedName).split(' ').filter(Boolean);
            return siblingTokens.length === 1 && teamNamesMatch(name, observedName, matchOptions);
          });
          const observedTokens = normalizeTeamName(name).split(' ').filter(Boolean);
          if (observedTokens.length > 1
            && siblingShortNames.some(sibling => normalizeTeamName(team.name) === normalizeTeamName(sibling))) return false;
          return teamNamesMatch(team.name, name, matchOptions);
        })
      : exact;
    const observedTokens = normalizeTeamName(name).split(' ').filter(Boolean);
    const longSiblingNames = observedTeamNames.filter(observedName => {
      if (observedName === name) return false;
      const siblingTokens = normalizeTeamName(observedName).split(' ').filter(Boolean);
      return siblingTokens.length > 1 && teamNamesMatch(name, observedName, matchOptions);
    });
    const exactObserved = exact.length === 1 && observedTeamNames.includes(name);
    // An exact provider label observed in the same batch is positive identity
    // evidence, even when another club shares its city token.
    const ambiguousShortName = !exactObserved && observedTokens.length === 1
      && (variants.length > 1 || longSiblingNames.length > 0);
    if (variants.length === 1 && !ambiguousShortName) {
      teamId = variants[0].id;
      resolution = 'name-team';
    } else {
      teamId = crypto.randomUUID();
      db.prepare('INSERT INTO canonical_teams (id, sport, league, name, active) VALUES (?, ?, ?, ?, 1)')
        .run(teamId, 'basketball', competition.league, name);
      teamCreated = true;
    }
    putTeamAlias(db, {provider, providerTeamId, season, canonicalTeamId: teamId, sourceUrl});
  }

  if (!hasTable(db, 'basketball_clubs') || !hasTable(db, 'basketball_club_teams')) {
    return {teamId, clubId: null, competitionId: competition.id, league: competition.league, created: teamCreated, resolution};
  }

  const existingMap = db.prepare('SELECT club_id AS clubId FROM basketball_club_teams WHERE canonical_team_id = ?').get(teamId);
  if (existingMap) {
    return {teamId, clubId: existingMap.clubId, competitionId: competition.id, league: competition.league, created: teamCreated, resolution};
  }

  const normClub = normalizeClubName(name);
  const REGIONAL_SCOPES = new Set(['Europe', 'International', 'Adriatic', 'World']);
  const competitionCountry = competition.country && !REGIONAL_SCOPES.has(competition.country) ? competition.country : null;
  const resolvedCountry = country || competitionCountry || null;
  const matchingClubs = db.prepare('SELECT id, country FROM basketball_clubs WHERE normalized_name = ?').all(normClub);
  let club = null;
  if (resolvedCountry) {
    club = matchingClubs.find(item => item.country === resolvedCountry)
      || (matchingClubs.length === 1 && !matchingClubs[0].country ? matchingClubs[0] : null);
    if (club && !club.country) {
      db.prepare('UPDATE basketball_clubs SET country = ?, updated_at = ? WHERE id = ?')
        .run(resolvedCountry, now, club.id);
    }
  } else if (matchingClubs.length === 1) {
    club = matchingClubs[0];
  } else if (matchingClubs.length > 1) {
    // Ambiguous international club name across multiple countries: leave clubId unresolved.
    return {teamId, clubId: null, competitionId: competition.id, league: competition.league, created: teamCreated, resolution};
  }
  if (!club) {
    const clubId = crypto.randomUUID();
    db.prepare(`INSERT INTO basketball_clubs (id, canonical_name, normalized_name, country, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(clubId, name, normClub, resolvedCountry, now, now);
    club = {id: clubId};
  }
  db.prepare(`INSERT OR IGNORE INTO basketball_club_teams (canonical_team_id, club_id, competition_id, league, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(teamId, club.id, competition.id, competition.league, now);

  return {teamId, clubId: club.id, competitionId: competition.id, league: competition.league, created: teamCreated, resolution};
}

function recordCompetitionMembership(db, {
  canonicalPlayerId,
  clubId = null,
  canonicalTeamId,
  competitionId,
  league,
  season,
  observedAt,
  source,
  now = new Date().toISOString(),
}) {
  if (!hasTable(db, 'basketball_competition_memberships')) return null;
  const effectiveDate = String(observedAt || now).slice(0, 10);

  // Append-only bitemporal assertions: never mutate existing rows' effective_to so
  // historical knowledge-time cutoffs remain reproducible.
  const existingSameClub = db.prepare(`SELECT id
    FROM basketball_competition_memberships
    WHERE canonical_player_id = ? AND canonical_team_id = ? AND competition_id = ? AND season = ?
      AND effective_from <= ? AND created_at <= ?
      AND NOT EXISTS (
        SELECT 1 FROM basketball_competition_memberships newer
        WHERE newer.canonical_player_id = basketball_competition_memberships.canonical_player_id
          AND newer.competition_id = basketball_competition_memberships.competition_id
          AND newer.canonical_team_id != basketball_competition_memberships.canonical_team_id
          AND newer.effective_from > basketball_competition_memberships.effective_from
          AND newer.effective_from <= ?
          AND newer.created_at <= ?
      )
    ORDER BY effective_from DESC, created_at DESC LIMIT 1`).get(
    canonicalPlayerId, canonicalTeamId, competitionId, season,
    effectiveDate, now, effectiveDate, now,
  );

  if (existingSameClub) {
    return existingSameClub.id;
  }

  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO basketball_competition_memberships
    (id, canonical_player_id, club_id, canonical_team_id, competition_id, league, season, effective_from, effective_to, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`).run(
    id, canonicalPlayerId, clubId, canonicalTeamId, competitionId, league, season, effectiveDate, source, now, now,
  );
  return id;
}

function getPlayerMembershipAt(db, {canonicalPlayerId, date, competitionId = null, cutoffAt = null}) {
  if (!hasTable(db, 'basketball_competition_memberships')) return [];
  const target = String(date).slice(0, 10);
  const clauses = [
    'canonical_player_id = ?',
    'effective_from <= ?',
    '(effective_to IS NULL OR effective_to > ?)',
  ];
  const args = [canonicalPlayerId, target, target];
  if (competitionId) {
    clauses.push('competition_id = ?');
    args.push(competitionId);
  }
  if (cutoffAt) {
    clauses.push('created_at <= ?');
    args.push(cutoffAt);
  }
  const rows = db.prepare(`SELECT id, canonical_player_id AS canonicalPlayerId, club_id AS clubId,
      canonical_team_id AS canonicalTeamId, competition_id AS competitionId, league, season,
      effective_from AS effectiveFrom, effective_to AS effectiveTo, created_at AS createdAt
    FROM basketball_competition_memberships
    WHERE ${clauses.join(' AND ')}
    ORDER BY effective_from DESC, created_at DESC`).all(...args);

  const latestByCompetition = new Map();
  for (const row of rows) {
    if (!latestByCompetition.has(row.competitionId)) {
      latestByCompetition.set(row.competitionId, row);
    }
  }
  return [...latestByCompetition.values()];
}

function resolveBasketballPlayer(db, {
  provider,
  providerPlayerId,
  providerName,
  season,
  league = 'NBA',
  canonicalTeamId,
  clubId = null,
  birthDate = null,
  observedAt = new Date().toISOString(),
  knowledgeAt = new Date().toISOString(),
  sourceUrl = null,
}) {
  const competition = resolveBasketballCompetition(league);
  const hasAliasObs = hasTable(db, 'basketball_player_alias_observations');
  const existingAlias = db.prepare(`SELECT a.canonical_player_id AS canonicalPlayerId, a.resolution, a.confidence,
      p.created_at AS createdAt
      ${hasAliasObs ? ', ao.knowledge_at AS aliasKnowledgeAt' : ''}
    FROM player_aliases a
    JOIN canonical_players p ON p.id = a.canonical_player_id
    ${hasAliasObs ? 'LEFT JOIN basketball_player_alias_observations ao ON ao.provider = a.provider AND ao.provider_player_id = a.provider_player_id AND ao.season = a.season' : ''}
    WHERE a.provider = ? AND a.provider_player_id = ? AND a.season = ?`).get(provider, providerPlayerId, season);
  if (existingAlias && !hasAliasObs) {
    throw new Error('basketball_player_alias_observations table is required to resolve existing player aliases with point-in-time safety');
  }
  const aliasKnownAtCutoff = Boolean(
    existingAlias && hasAliasObs && existingAlias.aliasKnowledgeAt && existingAlias.aliasKnowledgeAt <= knowledgeAt,
  );
  if (existingAlias && aliasKnownAtCutoff) {
    recordCompetitionMembership(db, {
      canonicalPlayerId: existingAlias.canonicalPlayerId,
      clubId,
      canonicalTeamId,
      competitionId: competition.id,
      league: competition.league,
      season,
      observedAt,
      source: provider,
      now: knowledgeAt,
    });
    return {id: existingAlias.canonicalPlayerId, created: false, resolution: existingAlias.resolution, confidence: existingAlias.confidence};
  }

  const normName = normalizePersonName(providerName);
  const normBirthDate = birthDate ? String(birthDate).slice(0, 10) : null;
  const hasBirthDateObs = hasTable(db, 'basketball_player_birth_dates');
  const hasNameIndex = hasTable(db, 'basketball_player_name_index');
  if (hasNameIndex) {
    const unindexed = db.prepare(`SELECT p.id, p.display_name AS displayName
      FROM canonical_players p
      LEFT JOIN basketball_player_name_index ni ON ni.canonical_player_id = p.id
      WHERE p.sport = 'basketball' AND ni.canonical_player_id IS NULL`).all();
    if (unindexed.length > 0) {
      const insertIdx = db.prepare('INSERT OR IGNORE INTO basketball_player_name_index (canonical_player_id, normalized_name) VALUES (?, ?)');
      for (const row of unindexed) {
        insertIdx.run(row.id, normalizePersonName(row.displayName));
      }
    }
  }
  const birthDateExpr = hasBirthDateObs
    ? `(SELECT bd.birth_date FROM basketball_player_birth_dates bd
        WHERE bd.canonical_player_id = p.id AND bd.knowledge_at <= ?
        ORDER BY bd.knowledge_at DESC, bd.birth_date DESC LIMIT 1)`
    : 'NULL';
  const nameFilterExpr = hasNameIndex
    ? `ni.normalized_name = ?`
    : `lower(p.display_name) = lower(?)`;
  const candidateSql = `SELECT p.id, p.display_name AS displayName, ${birthDateExpr} AS birthDate, p.created_at AS createdAt
    FROM canonical_players p
    ${hasNameIndex ? 'JOIN basketball_player_name_index ni ON ni.canonical_player_id = p.id' : ''}
    WHERE p.sport = 'basketball' AND p.created_at <= ? AND ${nameFilterExpr}`;
  const candidateArgs = [
    ...(hasBirthDateObs ? [knowledgeAt] : []),
    knowledgeAt,
    ...(hasNameIndex ? [normName] : [providerName]),
  ];
  const candidates = db.prepare(candidateSql)
    .all(...candidateArgs)
    .filter(row => normalizePersonName(row.displayName) === normName)
    .filter(row => !normBirthDate || !row.birthDate || String(row.birthDate).slice(0, 10) === normBirthDate);

  let matched = null;
  let resolution = 'provider-id';
  let confidence = 1;

  const exactBirthDateMatches = normBirthDate
    ? candidates.filter(row => row.birthDate && String(row.birthDate).slice(0, 10) === normBirthDate)
    : [];

  const observedDate = String(observedAt || knowledgeAt).slice(0, 10);
  const hasActiveClubAtCutoff = candidateId => getPlayerMembershipAt(db, {
    canonicalPlayerId: candidateId,
    date: observedDate,
    cutoffAt: knowledgeAt,
  }).some(m => m.clubId === clubId);

  if (exactBirthDateMatches.length === 1) {
    matched = exactBirthDateMatches[0];
    resolution = 'name-team';
    confidence = 0.98;
  } else if (candidates.length === 1 && clubId && hasTable(db, 'basketball_competition_memberships')) {
    const candidate = candidates[0];
    if (hasActiveClubAtCutoff(candidate.id)) {
      matched = candidate;
      resolution = 'name-team';
      confidence = 0.92;
    }
  } else if (candidates.length > 1 && clubId && hasTable(db, 'basketball_competition_memberships')) {
    const clubMatches = candidates.filter(candidate => hasActiveClubAtCutoff(candidate.id));
    if (clubMatches.length === 1) {
      matched = clubMatches[0];
      resolution = 'name-team';
      confidence = 0.9;
    }
  }

  let canonicalPlayerId = matched?.id || null;
  let created = false;
  if (!canonicalPlayerId) {
    canonicalPlayerId = crypto.randomUUID();
    db.prepare('INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(canonicalPlayerId, 'basketball', providerName, normBirthDate, knowledgeAt);
    created = true;
  }

  if (hasNameIndex && normName) {
    db.prepare(`INSERT OR IGNORE INTO basketball_player_name_index (canonical_player_id, normalized_name)
      VALUES (?, ?)`).run(canonicalPlayerId, normName);
  }

  if (normBirthDate && hasBirthDateObs) {
    db.prepare(`INSERT INTO basketball_player_birth_dates (canonical_player_id, birth_date, knowledge_at)
      VALUES (?, ?, ?)
      ON CONFLICT(canonical_player_id, birth_date) DO UPDATE SET
        knowledge_at = CASE WHEN excluded.knowledge_at < basketball_player_birth_dates.knowledge_at THEN excluded.knowledge_at ELSE basketball_player_birth_dates.knowledge_at END`)
      .run(canonicalPlayerId, normBirthDate, knowledgeAt);
  }

  if (!existingAlias) {
    putPlayerAlias(db, {
      provider,
      providerPlayerId,
      providerName,
      season,
      canonicalPlayerId,
      canonicalTeamId,
      resolution,
      confidence,
      sourceUrl,
    });
    if (hasAliasObs) {
      db.prepare(`INSERT OR IGNORE INTO basketball_player_alias_observations
        (provider, provider_player_id, season, canonical_player_id, knowledge_at)
        VALUES (?, ?, ?, ?, ?)`).run(provider, providerPlayerId, season, canonicalPlayerId, knowledgeAt);
    }
  }

  recordCompetitionMembership(db, {
    canonicalPlayerId,
    clubId,
    canonicalTeamId,
    competitionId: competition.id,
    league: competition.league,
    season,
    observedAt,
    source: provider,
    now: knowledgeAt,
  });

  return {id: canonicalPlayerId, created, resolution, confidence};
}

function findDuplicateBasketballPlayers(db) {
  const rows = db.prepare('SELECT id, display_name AS displayName, birth_date AS birthDate FROM canonical_players WHERE sport = ?').all('basketball');
  const byNorm = new Map();
  for (const row of rows) {
    const key = normalizePersonName(row.displayName);
    if (!key) continue;
    if (!byNorm.has(key)) byNorm.set(key, []);
    byNorm.get(key).push(row);
  }
  const duplicates = [];
  for (const [normalizedName, players] of byNorm.entries()) {
    if (players.length > 1) {
      duplicates.push({normalizedName, players});
    }
  }
  return duplicates;
}

function listUnresolvedBasketballIdentities(db) {
  return db.prepare(`SELECT id, provider, provider_player_id AS providerPlayerId, provider_name AS providerName,
      season, reason, status, created_at AS createdAt
    FROM identity_review_queue WHERE sport = 'basketball' AND status = 'open'
    ORDER BY created_at DESC`).all();
}

module.exports = {
  normalizeClubName,
  resolveBasketballClubAndTeam,
  recordCompetitionMembership,
  getPlayerMembershipAt,
  resolveBasketballPlayer,
  findDuplicateBasketballPlayers,
  listUnresolvedBasketballIdentities,
};
