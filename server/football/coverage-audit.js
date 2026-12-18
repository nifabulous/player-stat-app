'use strict';

// F02 coverage assessment. Compares the P1 targets with what the code can actually do today. Nothing is
// inferred: a competition counts as wired for a provider only when that provider's own config names it.
// Wired is not the same as verified; data coverage is a separate question answered from imported rows.

const {P1_FOOTBALL_TARGETS} = require('./competition-targets');
const {normalizeText, competitionId: registryId} = require('../football-normalize');
const {COMPETITIONS: FLASHSCORE} = require('../providers/flashscore-football');
const {COMPETITION_CODES: FOOTBALL_DATA} = require('../import-football-data');

function targetNames(target) {
  return [target.name, ...target.aliases].map(normalizeText);
}

function registryMatch(target) {
  for (const name of [target.name, ...target.aliases]) {
    try { return registryId(name); } catch { /* not registered under this name */ }
  }
  return null;
}

function flashscoreMatch(target) {
  const names = new Set(targetNames(target));
  return Object.values(FLASHSCORE).find(config => names.has(normalizeText(config.label)))?.key || null;
}

function footballDataMatch(target) {
  const names = new Set(targetNames(target));
  return Object.entries(FOOTBALL_DATA).find(([, label]) => names.has(normalizeText(label)))?.[0] || null;
}

function auditTarget(target) {
  const registry = registryMatch(target);
  const flashscore = flashscoreMatch(target);
  const footballData = footballDataMatch(target);
  const wiredSources = [flashscore && 'flashscore', footballData && 'football-data.co.uk'].filter(Boolean);
  return {
    key: target.key, name: target.name, group: target.group, registered: Boolean(registry), registryId: registry,
    flashscoreKey: flashscore, footballDataCode: footballData, wiredSources,
    status: !registry ? 'unregistered' : wiredSources.length ? 'wired-unverified' : 'registered-no-provider',
  };
}

function auditFootballCoverage(targets = P1_FOOTBALL_TARGETS) {
  const rows = targets.map(auditTarget);
  const count = predicate => rows.filter(predicate).length;
  return {
    total: rows.length,
    byGroup: Object.fromEntries([...new Set(rows.map(r => r.group))].map(group => [group, count(r => r.group === group)])),
    registered: count(r => r.registered),
    wired: count(r => r.wiredSources.length > 0),
    unregistered: count(r => !r.registered),
    rows,
  };
}

module.exports = {auditFootballCoverage, auditTarget};
