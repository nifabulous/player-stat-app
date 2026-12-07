'use strict';

// Public face of the football linking library. The focused modules remain acyclic: the importer imports
// lower-level modules directly, while later callers can depend on this facade alone.

const normalize = require('./football-normalize');
const entities = require('./football-entities');
const matching = require('./football-match-linking');
const teamLinking = require('./football-team-linking');
const footballImport = require('./football-import');
const identityBridge = require('./football-identity-bridge');

module.exports = {
  normalizeSeason: normalize.normalizeSeason,
  competitionId: normalize.competitionId,
  birthDateFromAge: normalize.birthDateFromAge,
  ageDaysFromAge: normalize.ageDaysFromAge,
  fbrefPlayerKey: normalize.fbrefPlayerKey,
  FOOTBALL_ID_FLOOR: entities.FOOTBALL_ID_FLOOR,
  resolve: entities.resolve,
  mergePlayers: entities.mergePlayers,
  splitSourcePlayer: entities.splitSourcePlayer,
  orphanReport: entities.orphanReport,
  LINES_PRIORITY: matching.LINES_PRIORITY,
  LINEUPS_PRIORITY: matching.LINEUPS_PRIORITY,
  SCORE_PRIORITY: matching.SCORE_PRIORITY,
  seasonMatchCounts: matching.seasonMatchCounts,
  recomputeMatch: matching.recomputeMatch,
  linkSourceTeams: teamLinking.linkSourceTeams,
  STAT_COLUMNS: footballImport.STAT_COLUMNS,
  startRun: footballImport.startRun,
  finishRun: footballImport.finishRun,
  importSourceSeason: footballImport.importSourceSeason,
  bridgeFootballIdentities: identityBridge.bridgeFootballIdentities,
};
