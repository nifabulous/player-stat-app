'use strict';

const crypto = require('node:crypto');
const {listBasketballCompetitions} = require('../../basketball/competitions');

function slugifyCompetition(name, fallbackId = null) {
  const raw = String(name || '').trim();
  if (!raw) return '';
  const nfkd = raw.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const hasNonAsciiLetters = /[^\x00-\x7F]/u.test(nfkd) && /\p{L}/u.test(nfkd);
  if (!hasNonAsciiLetters) {
    const ascii = nfkd
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (ascii) return ascii;
  }
  const unicodeSlug = nfkd
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  if (unicodeSlug) return unicodeSlug;
  if (fallbackId) return `p2-${String(fallbackId).trim().toLowerCase()}`;
  return `p2-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10)}`;
}

function buildP1Lookup() {
  const keys = new Set();
  for (const comp of listBasketballCompetitions()) {
    keys.add(slugifyCompetition(comp.id));
    keys.add(slugifyCompetition(comp.league));
    keys.add(slugifyCompetition(comp.name));
    for (const alias of comp.aliases || []) {
      keys.add(slugifyCompetition(alias));
    }
  }
  return keys;
}

/**
 * Probe a sample provider batch to verify actual data capabilities before marking supported.
 * Never fabricates support for missing markets or stats.
 */
function probeBasketballCompetitionCapabilities(batch = {}) {
  const games = Array.isArray(batch.games) ? batch.games : [];
  const supported = [];
  const unsupported = new Set([
    'injuries',
    'rosters',
    'personal-fouls',
    'market-quotes',
    'period-props',
  ]);

  if (games.length > 0) {
    supported.push('fixtures');
  }
  const hasTeamScores = games.some(
    g => Number.isFinite(g.homeScore) && Number.isFinite(g.awayScore),
  );
  if (hasTeamScores) {
    supported.push('team-stats');
  }
  const hasPlayerBoxScores = games.some(
    g => Array.isArray(g.playerLines) && g.playerLines.some(l => Number.isFinite(l.points) || Number.isFinite(l.minutes)),
  );
  if (hasPlayerBoxScores) {
    supported.push('player-boxscores');
  }
  const hasPeriodScores = games.some(
    g => Array.isArray(g.periodScores) && g.periodScores.length > 0,
  );
  if (hasPeriodScores) {
    supported.push('period-scores');
  } else {
    unsupported.add('period-scores');
  }

  for (const cap of ['fixtures', 'team-stats', 'player-boxscores']) {
    if (!supported.includes(cap)) unsupported.add(cap);
  }

  return {
    provider: batch.provider || 'flashscore-web',
    requiresPaidKey: typeof batch.requiresPaidKey === 'boolean' ? batch.requiresPaidKey : null,
    supported,
    unsupported: Array.from(unsupported),
    sampleGames: games.length,
    verified: supported.includes('fixtures') && supported.includes('player-boxscores'),
  };
}

function mergeCapabilitySummary(target, probed) {
  for (const cap of probed.supported) {
    if (!target.supported.includes(cap)) {
      target.supported.push(cap);
      target.unsupported = target.unsupported.filter(u => u !== cap);
    }
  }
  if (probed.requiresPaidKey === true || target.requiresPaidKey === true) {
    target.requiresPaidKey = true;
  } else if (probed.requiresPaidKey === null || target.requiresPaidKey === null) {
    target.requiresPaidKey = null;
  } else {
    target.requiresPaidKey = false;
  }
  target.sampleGames += probed.sampleGames;
  target.verified = target.verified || probed.verified;
}

/**
 * Discover P2 basketball competitions from provider payloads while deduplicating P1 leagues.
 */
function discoverP2BasketballCompetitions(providerBatches = []) {
  const p1Keys = buildP1Lookup();
  const discovered = new Map();

  for (const batch of providerBatches) {
    if (!batch || !batch.league) continue;
    const baseSlug = slugifyCompetition(batch.league, batch.providerCompetitionId);
    if (!baseSlug || p1Keys.has(baseSlug)) continue;

    const countrySlug = batch.country ? slugifyCompetition(batch.country) : '';
    const providerCompId = batch.providerCompetitionId ? String(batch.providerCompetitionId).trim() : '';

    // Order-independent identity key: namespace provider IDs by provider + country
    const providerSlug = slugifyCompetition(batch.provider || 'flashscore-web') || 'provider';
    const identitySuffix = providerCompId
      ? `prov-${providerSlug}-${countrySlug || 'unspecified'}-${slugifyCompetition(providerCompId) || providerCompId.toLowerCase()}`
      : countrySlug
        ? `country-${countrySlug}`
        : 'unspecified';
    const mapKey = `${baseSlug}::${identitySuffix}`;

    const probed = probeBasketballCompetitionCapabilities(batch);
    const incomingSeasonFormat = batch.seasonFormat === 'calendar' || batch.seasonFormat === 'split'
      ? batch.seasonFormat
      : null;
    const hasValidRules = Number.isFinite(batch.regulationMinutes) && batch.regulationMinutes > 0
      && Number.isInteger(batch.periodCount) && batch.periodCount >= 1 && batch.periodCount <= 6
      && Number.isFinite(batch.periodMinutes) && batch.periodMinutes > 0
      && Math.abs((batch.periodCount * batch.periodMinutes) - batch.regulationMinutes) < 1e-6
      && Number.isInteger(batch.foulLimit) && batch.foulLimit >= 1;

    const existing = discovered.get(mapKey);
    if (!existing) {
      const publicId = identitySuffix === 'unspecified' ? baseSlug : `${baseSlug}-${identitySuffix}`;
      discovered.set(mapKey, {
        id: publicId,
        baseSlug,
        league: String(batch.league).trim(),
        name: String(batch.name || batch.league).trim(),
        country: batch.country || null,
        providerCompetitionId: providerCompId || null,
        sport: 'basketball',
        priority: 'P2',
        seasonFormat: incomingSeasonFormat || 'split',
        _seasonFormatVerified: Boolean(hasValidRules && incomingSeasonFormat),
        _seasonFormatExplicit: Boolean(incomingSeasonFormat),
        regulationMinutes: hasValidRules ? batch.regulationMinutes : null,
        periodCount: hasValidRules ? batch.periodCount : null,
        periodMinutes: hasValidRules ? batch.periodMinutes : null,
        foulLimit: hasValidRules ? batch.foulLimit : null,
        rulesVerified: hasValidRules,
        ruleConflict: false,
        providers: [probed.provider],
        capabilitiesByProvider: {
          [probed.provider]: probed,
        },
        capabilities: {
          providers: [probed.provider],
          requiresPaidKey: probed.requiresPaidKey,
          supported: [...probed.supported],
          unsupported: [...probed.unsupported],
          sampleGames: probed.sampleGames,
          verified: probed.verified,
        },
      });
    } else {
      if (!existing.ruleConflict) {
        if (!existing.rulesVerified && hasValidRules) {
          existing.regulationMinutes = batch.regulationMinutes;
          existing.periodCount = batch.periodCount;
          existing.periodMinutes = batch.periodMinutes;
          existing.foulLimit = batch.foulLimit;
          existing.rulesVerified = true;
        } else if (existing.rulesVerified && hasValidRules) {
          const rulesDiffer = existing.regulationMinutes !== batch.regulationMinutes
            || existing.periodCount !== batch.periodCount
            || existing.periodMinutes !== batch.periodMinutes
            || existing.foulLimit !== batch.foulLimit;
          if (rulesDiffer) {
            existing.rulesVerified = false;
            existing.ruleConflict = true;
            existing.regulationMinutes = null;
            existing.periodCount = null;
            existing.periodMinutes = null;
            existing.foulLimit = null;
          }
        }
      }
      if (incomingSeasonFormat) {
        if (hasValidRules) {
          if (!existing._seasonFormatVerified) {
            existing.seasonFormat = incomingSeasonFormat;
            existing._seasonFormatVerified = true;
            existing._seasonFormatExplicit = true;
          } else if (existing.seasonFormat !== incomingSeasonFormat) {
            existing.seasonFormat = 'unknown';
          }
        } else if (!existing._seasonFormatVerified) {
          if (!existing._seasonFormatExplicit) {
            existing.seasonFormat = incomingSeasonFormat;
            existing._seasonFormatExplicit = true;
          } else if (existing.seasonFormat !== incomingSeasonFormat) {
            existing.seasonFormat = 'unknown';
          }
        }
      }
      if (!existing.country && batch.country) {
        existing.country = batch.country;
      }
      if (!existing.providerCompetitionId && providerCompId) {
        existing.providerCompetitionId = providerCompId;
      }
      if (!existing.providers.includes(probed.provider)) {
        existing.providers.push(probed.provider);
        existing.capabilities.providers.push(probed.provider);
      }
      if (!existing.capabilitiesByProvider[probed.provider]) {
        existing.capabilitiesByProvider[probed.provider] = {
          ...probed,
          supported: [...probed.supported],
          unsupported: [...probed.unsupported],
        };
      } else {
        mergeCapabilitySummary(existing.capabilitiesByProvider[probed.provider], probed);
      }
      mergeCapabilitySummary(existing.capabilities, probed);
    }
  }

  return Array.from(discovered.values()).map(({_seasonFormatVerified, _seasonFormatExplicit, ...item}) => item);
}

module.exports = {
  discoverP2BasketballCompetitions,
  probeBasketballCompetitionCapabilities,
};
