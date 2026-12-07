'use strict';

const DEFAULT_PROVIDER = 'sportybet';
const EXCLUDED_TEAM = /\bmanchester\s+united\b/i;

function text(value) {
  return value == null ? '' : String(value).trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function slug(value) {
  return text(value)
    .replace(/&/g, 'and')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function sportyBetEventUrl(eventId, homeTeam, awayTeam) {
  return `https://www.sportybet.com/ng/sport/football/${slug(homeTeam)}_vs_${slug(awayTeam)}/${encodeURIComponent(text(eventId))}`;
}

function sourceUrl(value) {
  if (!text(value)) return null;
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' || !/(^|\.)sportybet\.com$/i.test(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeLeg(raw, index) {
  const leg = raw && typeof raw === 'object' ? raw : {};
  const homeTeam = text(leg.homeTeam || leg.home || leg.teamName);
  const awayTeam = text(leg.awayTeam || leg.away || leg.opponentName);
  return {
    id: text(leg.id) || `leg-${index + 1}`,
    provider: text(leg.provider).toLowerCase() || DEFAULT_PROVIDER,
    eventId: text(leg.eventId),
    sourceUrl: sourceUrl(leg.sourceUrl || leg.eventUrl),
    fixture: text(leg.fixture) || `${homeTeam} v ${awayTeam}`.trim(),
    homeTeam,
    awayTeam,
    market: text(leg.market) || null,
    marketLabel: text(leg.marketLabel),
    selection: text(leg.selection) || null,
    selectionLabel: text(leg.selectionLabel || leg.selection),
    line: number(leg.line),
    odds: number(leg.odds),
    capturedAt: text(leg.capturedAt) || null,
    stale: Boolean(leg.stale),
    suspended: Boolean(leg.suspended),
    group: text(leg.group) || 'default',
  };
}

function rejectionReasons(leg, provider) {
  if (leg.provider !== provider) return [`unsupported-provider:${leg.provider || 'unknown'}`];
  if (EXCLUDED_TEAM.test(`${leg.homeTeam} ${leg.awayTeam} ${leg.fixture}`)) {
    return ['excluded-team:manchester-united'];
  }
  if (!leg.eventId && !leg.sourceUrl) return ['missing-event-id'];
  if (!leg.marketLabel) return ['missing-market-label'];
  if (leg.stale) return ['stale-market'];
  if (leg.suspended) return ['suspended-market'];
  if (leg.odds === null || leg.odds <= 1) return ['missing-price'];
  return [];
}

function exportedLeg(leg) {
  const eventUrl = leg.sourceUrl || sportyBetEventUrl(leg.eventId, leg.homeTeam, leg.awayTeam);
  return {
    id: leg.id,
    provider: leg.provider,
    eventId: leg.eventId,
    eventUrl,
    fixture: leg.fixture,
    market: leg.market,
    marketLabel: leg.marketLabel,
    selection: leg.selection,
    selectionLabel: leg.selectionLabel,
    line: leg.line,
    odds: leg.odds,
    capturedAt: leg.capturedAt,
  };
}

function buildTicketExport(rawLegs, {generatedAt = new Date().toISOString(), provider = DEFAULT_PROVIDER} = {}) {
  if (!Array.isArray(rawLegs) || !rawLegs.length) throw new Error('at least one leg is required');
  if (rawLegs.length > 100) throw new Error('at most 100 legs are supported');
  const requestedProvider = text(provider).toLowerCase() || DEFAULT_PROVIDER;
  const normalized = rawLegs.map(normalizeLeg);
  const eligible = [];
  const rejected = [];
  const ids = new Set();

  for (const leg of normalized) {
    if (ids.has(leg.id)) {
      rejected.push({...leg, reasons: ['duplicate-id']});
      continue;
    }
    ids.add(leg.id);
    const reasons = rejectionReasons(leg, requestedProvider);
    if (reasons.length) rejected.push({...leg, reasons});
    else eligible.push(exportedLeg(leg));
  }

  eligible.sort((left, right) => {
    const leftGroup = normalized.find(leg => leg.id === left.id)?.group || 'default';
    const rightGroup = normalized.find(leg => leg.id === right.id)?.group || 'default';
    return leftGroup.localeCompare(rightGroup) || left.id.localeCompare(right.id);
  });
  rejected.sort((left, right) => left.id.localeCompare(right.id));

  const groups = new Map();
  for (const leg of eligible) {
    const group = normalized.find(item => item.id === leg.id)?.group || 'default';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(leg);
  }

  return {
    researchOnly: true,
    provider: requestedProvider,
    generatedAt,
    eligible,
    rejected,
    groups: [...groups.entries()].map(([name, legs]) => ({name, legs})),
  };
}

module.exports = {buildTicketExport, sportyBetEventUrl};
