'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const {openDb} = require('../server/db');
const {euroleague} = require('../server/providers/basketball');
const {importBasketballBatch} = require('../server/basketball/history-import');
const {
  getPlayerMembershipAt,
  findDuplicateBasketballPlayers,
  resolveBasketballClubAndTeam,
  resolveBasketballPlayer,
} = require('../server/basketball/identity');

const DRAFT_MIGRATION_SQL = fs.readFileSync(
  path.join(__dirname, '..', 'server', 'migration-drafts', 'basketball', '001_basketball_memberships_and_workload.sql'),
  'utf8',
);

function euroleagueSampleBatch() {
  const schedulePayload = [
    {
      gameCode: 1,
      date: '2026-12-10T19:00:00.000Z',
      played: true,
      home: {code: 'RMB', name: 'Real Madrid', score: 24},
      away: {code: 'OLY', name: 'Olympiacos', score: 20},
    },
    {
      gameCode: 2,
      date: '2026-12-20T19:00:00.000Z',
      played: false,
      home: {code: 'RMB', name: 'Real Madrid'},
      away: {code: 'OLY', name: 'Olympiacos'},
    },
  ];
  const boxscoresByGameCode = {
    1: {
      local: {
        players: [
          {
            player: {person: {code: 'P001', name: 'Mario Hezonja', birthDate: '1995-02-25', position: 'SF'}},
            timePlayed: '31:00',
            startFive: true,
            points: 24,
            totalRebounds: 6,
            assistances: 3,
          },
        ],
      },
      road: {
        players: [
          {
            player: {person: {code: 'P101', name: 'Sasha Vezenkov', birthDate: '1995-08-06', position: 'PF'}},
            timePlayed: '33:00',
            startFive: true,
            points: 20,
            totalRebounds: 8,
            assistances: 2,
          },
        ],
      },
    },
  };
  return euroleague.buildEuroLeagueBatch({
    schedulePayload,
    boxscoresByGameCode,
    season: '2026/27',
    fetchedAt: '2026-12-11T08:00:00.000Z',
  });
}

test('importBasketballBatch imports EuroLeague history, skips finals incrementally, and links cross-competition clubs and players', () => {
  const db = openDb(':memory:');
  db.exec(DRAFT_MIGRATION_SQL);
  try {
    const batch = euroleagueSampleBatch();

    const dry = importBasketballBatch(db, batch, {dryRun: true});
    assert.equal(dry.dryRun, true);
    assert.equal(dry.fixturesSeen, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM games').get().count, 0);

    const first = importBasketballBatch(db, batch, {now: '2026-12-11T08:05:00.000Z'});
    assert.equal(first.dryRun, false);
    assert.equal(first.canonicalGamesChanged, 2);
    assert.equal(first.playerLinesChanged, 2);
    assert.equal(first.skippedFinalGames, 0);

    const second = importBasketballBatch(db, batch, {now: '2026-12-12T08:05:00.000Z'});
    assert.equal(second.skippedFinalGames, 1);
    assert.equal(second.canonicalGamesChanged, 1);

    // Import Spanish Liga ACB game for the same club ("CB Real Madrid") and player ("Mario Hezonja") with a different provider ID
    const acbBatch = {
      sport: 'basketball',
      league: 'Spanish Liga ACB',
      season: '2026/27',
      provider: 'flashscore-web',
      fetchedAt: '2026-12-14T08:00:00.000Z',
      teams: [
        {providerTeamId: 'fs-acb-rmb', name: 'CB Real Madrid'},
        {providerTeamId: 'fs-acb-bar', name: 'FC Barcelona'},
      ],
      games: [
        {
          providerGameId: 'acb-g1',
          scheduledAt: '2026-12-13T18:00:00.000Z',
          status: 'final',
          homeProviderTeamId: 'fs-acb-rmb',
          awayProviderTeamId: 'fs-acb-bar',
          homeScore: 18,
          awayScore: 15,
          playerLines: [
            {
              providerPlayerId: 'fs-hezonja',
              providerName: 'Mario Hezonja',
              providerTeamId: 'fs-acb-rmb',
              minutes: 26,
              points: 18,
              counts: {gp: 1, min: 26, reb: 5, ast: 2},
            },
            {
              providerPlayerId: 'fs-punter',
              providerName: 'Kevin Punter',
              providerTeamId: 'fs-acb-bar',
              minutes: 28,
              points: 15,
              counts: {gp: 1, min: 28, reb: 3, ast: 4},
            },
          ],
        },
      ],
    };
    importBasketballBatch(db, acbBatch, {now: '2026-12-14T08:05:00.000Z'});

    // Mario Hezonja must resolve to ONE canonical player across EuroLeague and Spanish Liga ACB
    const hezonjaRows = db.prepare(`SELECT id FROM canonical_players WHERE display_name = 'Mario Hezonja'`).all();
    assert.equal(hezonjaRows.length, 1);
    const hezonjaId = hezonjaRows[0].id;
    assert.equal(findDuplicateBasketballPlayers(db).length, 0);

    // Real Madrid in EuroLeague and CB Real Madrid in ACB must share one club_id
    const clubs = db.prepare(`SELECT DISTINCT club_id AS clubId FROM basketball_club_teams WHERE league IN ('EuroLeague', 'Spanish Liga ACB') AND canonical_team_id IN (
      SELECT id FROM canonical_teams WHERE name LIKE '%Real Madrid%'
    )`).all();
    assert.equal(clubs.length, 1);

    // Date-effective transfer: Mario Hezonja moves to Panathinaikos on 2027-01-15
    const pao = resolveBasketballClubAndTeam(db, {
      provider: 'euroleague-api',
      providerTeamId: 'euroleague-team-PAO',
      season: '2026/27',
      league: 'EuroLeague',
      name: 'Panathinaikos BC',
    });
    const transferred = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'euroleague-player-P001-PAO',
      providerName: 'Mario Hezonja',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      birthDate: '1995-02-25',
      observedAt: '2027-01-15T19:00:00.000Z',
    });
    assert.equal(transferred.id, hezonjaId);

    const decMembership = getPlayerMembershipAt(db, {canonicalPlayerId: hezonjaId, date: '2026-12-20', competitionId: 'euroleague'});
    assert.equal(decMembership.length, 1);
    assert.equal(decMembership[0].clubId, clubs[0].clubId);

    const janMembership = getPlayerMembershipAt(db, {canonicalPlayerId: hezonjaId, date: '2027-01-20', competitionId: 'euroleague'});
    assert.equal(janMembership.length, 1);
    assert.equal(janMembership[0].clubId, pao.clubId);

    // Return stint (A -> B -> A): returning to Real Madrid on 2027-02-10 creates a new open stint
    const rmbTeam = resolveBasketballClubAndTeam(db, {
      provider: 'euroleague-api',
      providerTeamId: 'euroleague-team-RMB',
      season: '2026/27',
      league: 'EuroLeague',
      name: 'Real Madrid',
    });
    resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'euroleague-player-P001-RMB-RET',
      providerName: 'Mario Hezonja',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: rmbTeam.teamId,
      clubId: rmbTeam.clubId,
      birthDate: '1995-02-25',
      observedAt: '2027-02-10T19:00:00.000Z',
    });
    const febMembership = getPlayerMembershipAt(db, {canonicalPlayerId: hezonjaId, date: '2027-02-15', competitionId: 'euroleague'});
    assert.equal(febMembership.length, 1);
    assert.equal(febMembership[0].clubId, rmbTeam.clubId);

    // Unique exact birth-date match wins over a same-name candidate with missing birth_date
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('dup-no-dob', 'basketball', 'Mario Hezonja', NULL, '2026-10-01T00:00:00.000Z')`).run();
    const exactDobMatch = resolveBasketballPlayer(db, {
      provider: 'flashscore-web',
      providerPlayerId: 'fs-hezonja-dob-check',
      providerName: 'Mario Hezonja',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: rmbTeam.teamId,
      clubId: rmbTeam.clubId,
      birthDate: '1995-02-25',
      observedAt: '2027-02-16T19:00:00.000Z',
    });
    assert.equal(exactDobMatch.id, hezonjaId);

    // Out-of-order earlier game import for Real Madrid (2026-12-01) must not stretch future Feb stint over Jan PAO stint
    resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'euroleague-player-P001',
      providerName: 'Mario Hezonja',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: rmbTeam.teamId,
      clubId: rmbTeam.clubId,
      birthDate: '1995-02-25',
      observedAt: '2026-12-01T19:00:00.000Z',
    });
    const stillPaoInJan = getPlayerMembershipAt(db, {canonicalPlayerId: hezonjaId, date: '2027-01-20', competitionId: 'euroleague'});
    assert.equal(stillPaoInJan.length, 1);
    assert.equal(stillPaoInJan[0].clubId, pao.clubId);

    // FC Barcelona and Barcelona must normalize to the same club, and missing stats must stay NULL (not 0)
    const barcaEuro = resolveBasketballClubAndTeam(db, {
      provider: 'euroleague-api',
      providerTeamId: 'euroleague-team-BAR',
      season: '2026/27',
      league: 'EuroLeague',
      name: 'Barcelona',
    });
    const barcaAcb = db.prepare(`SELECT club_id AS clubId FROM basketball_club_teams bct
      JOIN canonical_teams ct ON ct.id = bct.canonical_team_id
      WHERE ct.name = 'FC Barcelona'`).get();
    assert.equal(barcaEuro.clubId, barcaAcb.clubId);

    importBasketballBatch(db, {
      sport: 'basketball',
      league: 'EuroLeague',
      season: '2026/27',
      provider: 'euroleague-api',
      fetchedAt: '2026-12-22T08:00:00.000Z',
      teams: [
        {providerTeamId: 'euroleague-team-RMB', name: 'Real Madrid'},
        {providerTeamId: 'euroleague-team-BAR', name: 'Barcelona'},
      ],
      games: [
        {
          providerGameId: 'el-missing-stats',
          scheduledAt: '2026-12-21T19:00:00.000Z',
          status: 'scheduled',
          homeProviderTeamId: 'euroleague-team-RMB',
          awayProviderTeamId: 'euroleague-team-BAR',
          playerLines: [
            {
              providerPlayerId: 'el-unknown-line',
              providerName: 'Unknown Line Player',
              providerTeamId: 'euroleague-team-BAR',
              minutes: null,
              points: null,
              counts: {},
            },
          ],
        },
      ],
    });
    const unknownLine = db.prepare(`SELECT played, availability_status AS availabilityStatus, minutes, points
      FROM player_game_lines WHERE provider = 'euroleague-api' AND minutes IS NULL`).get();
    assert.equal(unknownLine.played, 0);
    assert.equal(unknownLine.availabilityStatus, 'unknown');
    assert.equal(unknownLine.minutes, null);
    assert.equal(unknownLine.points, null);

    // Knowledge-time cutoff: PAO membership observed on 2027-03-02 must not hide prior stint at cutoffAt 2027-03-01T12:00:00.000Z
    const futureTransfer = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'euroleague-player-P001-LATE-OBS',
      providerName: 'Mario Hezonja',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      birthDate: '1995-02-25',
      observedAt: '2027-03-01T19:00:00.000Z',
      knowledgeAt: '2027-03-02T10:00:00.000Z',
    });
    assert.equal(futureTransfer.id, hezonjaId);
    const atEarlyCutoff = getPlayerMembershipAt(db, {
      canonicalPlayerId: hezonjaId,
      date: '2027-03-05',
      competitionId: 'euroleague',
      cutoffAt: '2027-03-01T12:00:00.000Z',
    });
    assert.equal(atEarlyCutoff.length, 1);
    assert.equal(atEarlyCutoff[0].clubId, rmbTeam.clubId);

    const afterLateKnowledge = getPlayerMembershipAt(db, {
      canonicalPlayerId: hezonjaId,
      date: '2027-03-05',
      competitionId: 'euroleague',
      cutoffAt: '2027-03-03T12:00:00.000Z',
    });
    assert.equal(afterLateKnowledge.length, 1);
    assert.equal(afterLateKnowledge[0].clubId, pao.clubId);

    // Secondary provider importing a 'scheduled' copy of an already-final canonical game must not downgrade it
    const downgradeAttempt = importBasketballBatch(db, {
      sport: 'basketball',
      league: 'EuroLeague',
      season: '2026/27',
      provider: 'flashscore-web',
      fetchedAt: '2026-12-12T08:00:00.000Z',
      teams: [
        {providerTeamId: 'fs-rmb', name: 'Real Madrid'},
        {providerTeamId: 'fs-oly', name: 'Olympiacos'},
      ],
      games: [
        {
          providerGameId: 'fs-el-dup-1',
          scheduledAt: '2026-12-10T19:00:00.000Z',
          status: 'scheduled',
          homeProviderTeamId: 'fs-rmb',
          awayProviderTeamId: 'fs-oly',
          homeScore: null,
          awayScore: null,
          playerLines: [],
        },
        {
          providerGameId: 'fs-el-dup-final-null-scores',
          scheduledAt: '2026-12-10T19:00:00.000Z',
          status: 'final',
          homeProviderTeamId: 'fs-rmb',
          awayProviderTeamId: 'fs-oly',
          homeScore: null,
          awayScore: null,
          playerLines: [],
        },
      ],
    }, {refreshFinal: true});
    assert.equal(downgradeAttempt.skippedFinalGames, 2);
    const preservedFinal = db.prepare(`SELECT status, home_score AS homeScore, away_score AS awayScore
      FROM games WHERE league = 'EuroLeague' AND scheduled_at = '2026-12-10T19:00:00.000Z'`).get();
    assert.equal(preservedFinal.status, 'final');
    assert.equal(preservedFinal.homeScore, 24);
    assert.equal(preservedFinal.awayScore, 20);

    // 0-minute, 0-point line on a final game without explicit played flag must be stored as did-not-play (played = 0)
    importBasketballBatch(db, {
      sport: 'basketball',
      league: 'EuroLeague',
      season: '2026/27',
      provider: 'euroleague-api',
      fetchedAt: '2026-12-23T08:00:00.000Z',
      teams: [
        {providerTeamId: 'euroleague-team-RMB', name: 'Real Madrid'},
        {providerTeamId: 'euroleague-team-BAR', name: 'Barcelona'},
      ],
      games: [
        {
          providerGameId: 'el-zero-min-dnp',
          scheduledAt: '2026-12-22T19:00:00.000Z',
          status: 'final',
          homeProviderTeamId: 'euroleague-team-RMB',
          awayProviderTeamId: 'euroleague-team-BAR',
          homeScore: 0,
          awayScore: 0,
          playerLines: [
            {
              providerPlayerId: 'el-zero-dnp',
              providerName: 'Zero Minute DNP',
              providerTeamId: 'euroleague-team-BAR',
              minutes: 0,
              points: 0,
              counts: {},
            },
          ],
        },
      ],
    });
    const zeroDnp = db.prepare(`SELECT l.played, l.availability_status AS availabilityStatus, p.created_at AS createdAt
      FROM player_game_lines l JOIN canonical_players p ON p.id = l.player_id
      WHERE p.display_name = 'Zero Minute DNP'`).get();
    assert.equal(zeroDnp.played, 0);
    assert.equal(zeroDnp.availabilityStatus, 'did-not-play');
    assert.equal(zeroDnp.createdAt, '2026-12-23T08:00:00.000Z');

    // Future-only club membership must not resolve an earlier same-name record
    const futurePlayer = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'future-only-p1',
      providerName: 'Future Transfer Player',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      observedAt: '2027-04-01T19:00:00.000Z',
      knowledgeAt: '2027-04-01T22:00:00.000Z',
    });
    const earlierUnlinked = resolveBasketballPlayer(db, {
      provider: 'flashscore-web',
      providerPlayerId: 'early-unlinked-p1',
      providerName: 'Future Transfer Player',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      observedAt: '2026-11-01T19:00:00.000Z',
      knowledgeAt: '2026-11-01T22:00:00.000Z',
    });
    assert.notEqual(earlierUnlinked.id, futurePlayer.id);

    // Explicit played: true with 0 minutes and 0 points on a final game must keep availabilityStatus = 'played'
    importBasketballBatch(db, {
      sport: 'basketball',
      league: 'EuroLeague',
      season: '2026/27',
      provider: 'euroleague-api',
      fetchedAt: '2026-12-24T08:00:00.000Z',
      teams: [
        {providerTeamId: 'euroleague-team-RMB', name: 'Real Madrid'},
        {providerTeamId: 'euroleague-team-BAR', name: 'Barcelona'},
      ],
      games: [
        {
          providerGameId: 'el-explicit-played-zero',
          scheduledAt: '2026-12-23T19:00:00.000Z',
          status: 'final',
          homeProviderTeamId: 'euroleague-team-RMB',
          awayProviderTeamId: 'euroleague-team-BAR',
          homeScore: 0,
          awayScore: 0,
          playerLines: [
            {
              providerPlayerId: 'el-played-zero',
              providerName: 'Explicit Played Zero',
              providerTeamId: 'euroleague-team-BAR',
              played: true,
              minutes: 0,
              points: 0,
              counts: {},
            },
          ],
        },
      ],
    });
    const playedZero = db.prepare(`SELECT l.played, l.availability_status AS availabilityStatus
      FROM player_game_lines l JOIN canonical_players p ON p.id = l.player_id
      WHERE p.display_name = 'Explicit Played Zero'`).get();
    assert.equal(playedZero.played, 1);
    assert.equal(playedZero.availabilityStatus, 'played');

    // Out-of-order historical resolution using a future alias must not attach the future canonical player
    const replayBeforeFuture = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'future-only-p1',
      providerName: 'Future Transfer Player',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      observedAt: '2026-11-15T19:00:00.000Z',
      knowledgeAt: '2026-11-15T22:00:00.000Z',
    });
    assert.notEqual(replayBeforeFuture.id, futurePlayer.id);

    // Alias linked AFTER cutoff to a player who predated cutoff must not satisfy a pre-cutoff lookup
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('old-player-late-alias', 'basketball', 'Late Alias Star', NULL, '2026-10-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO player_aliases (provider, provider_player_id, season, canonical_player_id, provider_name, resolution, confidence)
      VALUES ('euroleague-api', 'late-alias-id', '2026/27', 'old-player-late-alias', 'Late Alias Star', 'provider-id', 1)`).run();
    db.prepare(`INSERT INTO basketball_player_alias_observations (provider, provider_player_id, season, canonical_player_id, knowledge_at)
      VALUES ('euroleague-api', 'late-alias-id', '2026/27', 'old-player-late-alias', '2027-02-01T00:00:00.000Z')`).run();
    const preAliasLookup = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'late-alias-id',
      providerName: 'Late Alias Star',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      observedAt: '2026-11-10T19:00:00.000Z',
      knowledgeAt: '2026-11-10T22:00:00.000Z',
    });
    assert.notEqual(preAliasLookup.id, 'old-player-late-alias');

    // Birth date learned at a later knowledgeAt must not resolve an earlier pre-cutoff lookup
    db.prepare(`INSERT INTO basketball_player_birth_dates (canonical_player_id, birth_date, knowledge_at)
      VALUES ('old-player-late-alias', '1997-05-12', '2027-02-05T00:00:00.000Z')`).run();
    const preDobLookup = resolveBasketballPlayer(db, {
      provider: 'flashscore-web',
      providerPlayerId: 'fs-late-dob-check',
      providerName: 'Late Alias Star',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: null,
      birthDate: '1997-05-12',
      observedAt: '2026-11-20T19:00:00.000Z',
      knowledgeAt: '2026-11-20T22:00:00.000Z',
    });
    assert.notEqual(preDobLookup.id, 'old-player-late-alias');

    // Untimestamped alias (missing basketball_player_alias_observations row) must fail closed
    db.prepare(`INSERT INTO player_aliases (provider, provider_player_id, season, canonical_player_id, provider_name, resolution, confidence)
      VALUES ('flashscore-web', 'untimestamped-alias-id', '2026/27', 'old-player-late-alias', 'Late Alias Star', 'provider-id', 1)`).run();
    const untimestampedLookup = resolveBasketballPlayer(db, {
      provider: 'flashscore-web',
      providerPlayerId: 'untimestamped-alias-id',
      providerName: 'Late Alias Star',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: null,
      observedAt: '2026-11-21T19:00:00.000Z',
      knowledgeAt: '2026-11-21T22:00:00.000Z',
    });
    assert.notEqual(untimestampedLookup.id, 'old-player-late-alias');

    // Unindexed legacy player with diacritic ('Nikola Jokić') must still normalize and match 'Nikola Jokic'
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('legacy-jokic', 'basketball', 'Nikola Jokić', NULL, '2026-10-01T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO basketball_competition_memberships
      (id, canonical_player_id, club_id, canonical_team_id, competition_id, league, season, effective_from, effective_to, source, created_at, updated_at)
      VALUES ('m-legacy-jokic', 'legacy-jokic', ?, ?, 'euroleague', 'EuroLeague', '2026/27', '2026-10-05', NULL, 'seed', '2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z')`)
      .run(pao.clubId, pao.teamId);
    const legacyMatch = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'el-jokic-ascii',
      providerName: 'Nikola Jokic',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: pao.teamId,
      clubId: pao.clubId,
      observedAt: '2026-11-25T19:00:00.000Z',
      knowledgeAt: '2026-11-25T22:00:00.000Z',
    });
    assert.equal(legacyMatch.id, 'legacy-jokic');

    // Same normalized club name in two different countries must stay separate, and international lookup must stay unresolved
    const greekClub = resolveBasketballClubAndTeam(db, {
      provider: 'flashscore-web',
      providerTeamId: 'fs-gr-olympia',
      season: '2026/27',
      league: 'Greek Basketball League',
      name: 'Olympia BC',
    });
    const italianClub = resolveBasketballClubAndTeam(db, {
      provider: 'flashscore-web',
      providerTeamId: 'fs-it-olympia',
      season: '2026/27',
      league: 'Italian Lega Basket Serie A',
      name: 'Olympia',
    });
    assert.notEqual(greekClub.clubId, italianClub.clubId);
    const ambiguousEuro = resolveBasketballClubAndTeam(db, {
      provider: 'euroleague-api',
      providerTeamId: 'el-olympia',
      season: '2026/27',
      league: 'EuroLeague',
      name: 'Olympia',
    });
    assert.equal(ambiguousEuro.clubId, null);
  } finally {
    db.close();
  }
});

test('resolveBasketballPlayer fails closed on unversioned birth dates when draft tables are absent', () => {
  const db = openDb(':memory:');
  try {
    db.exec('DROP TABLE basketball_player_alias_observations');
    db.prepare(`INSERT INTO canonical_teams (id, sport, league, name, active)
      VALUES ('t-no-draft', 'basketball', 'EuroLeague', 'Test Club', 1)`).run();
    db.prepare(`INSERT INTO canonical_players (id, sport, display_name, birth_date, created_at)
      VALUES ('p-unversioned-dob', 'basketball', 'Unversioned Dob Player', '1996-04-10', '2026-10-01T00:00:00.000Z')`).run();
    const resolved = resolveBasketballPlayer(db, {
      provider: 'euroleague-api',
      providerPlayerId: 'el-unversioned-dob',
      providerName: 'Unversioned Dob Player',
      season: '2026/27',
      league: 'EuroLeague',
      canonicalTeamId: 't-no-draft',
      clubId: null,
      birthDate: '1996-04-10',
      observedAt: '2026-11-01T19:00:00.000Z',
      knowledgeAt: '2026-11-01T22:00:00.000Z',
    });
    assert.notEqual(resolved.id, 'p-unversioned-dob');
    assert.throws(
      () => resolveBasketballPlayer(db, {
        provider: 'euroleague-api',
        providerPlayerId: 'el-unversioned-dob',
        providerName: 'Unversioned Dob Player',
        season: '2026/27',
        league: 'EuroLeague',
        canonicalTeamId: 't-no-draft',
        clubId: null,
        observedAt: '2026-11-02T19:00:00.000Z',
        knowledgeAt: '2026-11-02T22:00:00.000Z',
      }),
      /basketball_player_alias_observations/,
    );
  } finally {
    db.close();
  }
});
