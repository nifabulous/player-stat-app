'use strict';

const DEFAULT_PROVIDER = 'sportybet';
const SUPPORTED_PROVIDERS = new Set(['sportybet', 'stake']);
const DEFAULT_EXCLUDED_TEAMS = ['manchester united'];

function text(value) {
  return value == null ? '' : String(value).trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeProviderName(value) {
  const raw = text(value).toLowerCase();
  if (!raw) return DEFAULT_PROVIDER;
  if (raw === 'stake-sportsbook' || raw.startsWith('stake')) return 'stake';
  if (raw.startsWith('sportybet')) return 'sportybet';
  return raw;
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

function stakeSportsbookUrl(sport = 'basketball') {
  return sport === 'football'
    ? 'https://stake.com/sports/soccer'
    : 'https://stake.com/sports/basketball/usa/nba';
}

function sourceUrl(value, provider = DEFAULT_PROVIDER) {
  if (!text(value)) return null;
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:') return null;
    if (provider === 'sportybet' && /(^|\.)sportybet\.com$/i.test(url.hostname)) return url.toString();
    if (provider === 'stake' && /(^|\.)stake\.com$/i.test(url.hostname)) return url.toString();
    return null;
  } catch {
    return null;
  }
}

function normalizeLeg(raw, index) {
  const leg = raw && typeof raw === 'object' ? raw : {};
  const provider = normalizeProviderName(leg.provider);
  const homeTeam = text(leg.homeTeam || leg.home || leg.teamName);
  const awayTeam = text(leg.awayTeam || leg.away || leg.opponentName);
  const sport = text(leg.sport).toLowerCase() || (leg.playerId ? 'basketball' : 'football');
  return {
    id: text(leg.id) || `leg-${index + 1}`,
    provider,
    sport,
    eventId: text(leg.eventId),
    sourceUrl: sourceUrl(leg.sourceUrl || leg.eventUrl, provider),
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

function excludedTeamMatch(leg, excludedTeams = DEFAULT_EXCLUDED_TEAMS) {
  const haystack = `${leg.homeTeam} ${leg.awayTeam} ${leg.fixture}`;
  for (const name of excludedTeams) {
    const clean = text(name);
    if (!clean) continue;
    const pattern = new RegExp(`\\b${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'i');
    if (pattern.test(haystack)) return `excluded-team:${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  }
  return null;
}

function rejectionReasons(leg, requestedProvider, excludedTeams) {
  if (requestedProvider === 'auto') {
    if (!SUPPORTED_PROVIDERS.has(leg.provider)) return [`unsupported-provider:${leg.provider || 'unknown'}`];
  } else if (leg.provider !== requestedProvider) {
    return [`unsupported-provider:${leg.provider || 'unknown'}`];
  }
  const excluded = excludedTeamMatch(leg, excludedTeams);
  if (excluded) return [excluded];
  if (leg.provider === 'sportybet' && !leg.eventId && !leg.sourceUrl) return ['missing-event-id'];
  if (leg.provider === 'stake' && !leg.eventId && !leg.sourceUrl && (!leg.homeTeam || !leg.awayTeam)) return ['missing-event-id'];
  if (!leg.marketLabel) return ['missing-market-label'];
  if (leg.stale) return ['stale-market'];
  if (leg.suspended) return ['suspended-market'];
  if (leg.odds === null || leg.odds <= 1) return ['missing-price'];
  return [];
}

function exportedLeg(leg) {
  const eventUrl = leg.sourceUrl || (leg.provider === 'stake'
    ? stakeSportsbookUrl(leg.sport)
    : sportyBetEventUrl(leg.eventId, leg.homeTeam, leg.awayTeam));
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

function resolveExcludedTeams(excludedTeams) {
  if (Array.isArray(excludedTeams)) return excludedTeams;
  const fromEnv = text(process.env.PSL_EXCLUDED_TEAMS);
  if (fromEnv) return fromEnv.split(',').map(item => item.trim()).filter(Boolean);
  return DEFAULT_EXCLUDED_TEAMS;
}

function buildTicketExport(rawLegs, {generatedAt = new Date().toISOString(), provider = DEFAULT_PROVIDER, excludedTeams = null} = {}) {
  if (!Array.isArray(rawLegs) || !rawLegs.length) throw new Error('at least one leg is required');
  if (rawLegs.length > 100) throw new Error('at most 100 legs are supported');
  const rawProvider = text(provider).toLowerCase();
  const requestedProvider = rawProvider === 'auto' ? 'auto' : normalizeProviderName(rawProvider || DEFAULT_PROVIDER);
  const blockedTeams = resolveExcludedTeams(excludedTeams);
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
    const reasons = rejectionReasons(leg, requestedProvider, blockedTeams);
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
