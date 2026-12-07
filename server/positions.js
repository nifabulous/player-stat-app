'use strict';

const fs = require('node:fs');
const path = require('node:path');

const POSITION_CONFIDENCE = Object.freeze({official: 1, reviewed: .95, flashscore: .9, unknown: 0});
const POSITION_SOURCE_PRIORITY = Object.freeze({verified: 4, official: 3, reviewed: 2, flashscore: 1, unknown: 0});
const POSITIONS = new Set(['PG', 'SG', 'SF', 'PF', 'C']);
const MAP = {
  PG: ['PG', null], G: ['PG', 'SG'], SG: ['SG', null], 'G-F': ['SG', 'SF'], 'F-G': ['SF', 'SG'],
  SF: ['SF', null], F: ['SF', 'PF'], 'F-C': ['PF', 'C'], PF: ['PF', null], 'C-F': ['C', 'PF'], C: ['C', null],
};

function mapBasketballPosition(raw) {
  const value = String(raw ?? '').trim().toUpperCase();
  const mapped = MAP[value];
  return mapped ? {primaryPosition: mapped[0], secondaryPosition: mapped[1]} : {primaryPosition: null, secondaryPosition: null};
}

function loadPositionOverrides(filePath = path.join(__dirname, '..', 'data', 'player-position-overrides.json')) {
  if (!fs.existsSync(filePath)) return [];
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!value || value.version !== 1 || !Array.isArray(value.players)) throw new Error('position overrides must have version 1 and players');
  for (const [index, row] of value.players.entries()) {
    if (!row.canonicalPlayerId || !row.season || !row.sourceUrl || !row.retrievedAt || !row.reviewerNote) throw new Error(`position override ${index} is missing review evidence`);
    if (!POSITIONS.has(row.primaryPosition) || (row.secondaryPosition !== null && row.secondaryPosition !== undefined && !POSITIONS.has(row.secondaryPosition))) throw new Error(`position override ${index} has invalid position`);
  }
  return value.players;
}

function resolvePosition({official, reviewed, flashscore} = {}) {
  const source = official || reviewed || flashscore;
  if (!source || !source.rawPosition) return {primaryPosition: null, secondaryPosition: null, source: 'unknown', confidence: 0, sourceUrl: null, retrievedAt: null};
  const mapped = source.primaryPosition ? {primaryPosition: source.primaryPosition, secondaryPosition: source.secondaryPosition ?? null} : mapBasketballPosition(source.rawPosition);
  const sourceName = official ? 'official' : reviewed ? 'reviewed' : 'flashscore';
  return {...mapped, source: sourceName, confidence: POSITION_CONFIDENCE[sourceName], sourceUrl: source.sourceUrl ?? null, retrievedAt: source.retrievedAt ?? null, rawPosition: source.rawPosition};
}

module.exports = {POSITION_CONFIDENCE, POSITION_SOURCE_PRIORITY, mapBasketballPosition, loadPositionOverrides, resolvePosition};
