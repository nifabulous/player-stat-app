(function exposeBasketballLineup(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else if (root) root.PSLBasketballLineup = factory(root);
})(typeof window === 'object' ? window : null, function(){
  'use strict';

  const ROLE_ORDER = Object.freeze(['PG', 'SG', 'SF', 'PF', 'C']);
  const ROLES = Object.freeze({
    PG: 'Point guard',
    SG: 'Shooting guard',
    SF: 'Small forward',
    PF: 'Power forward',
    C: 'Centre',
    G: 'Guard',
    F: 'Forward',
    UN: 'Unassigned',
  });
  const SPECIFIC = new Set(ROLE_ORDER);
  const GENERIC = Object.freeze({G:['PG','SG'], F:['SF','PF']});
  // A lineup is tactical, not a claim that the player's roster position changed.
  // These adjacent-role fallbacks let duplicate positions fill a legal five.
  const FALLBACKS = Object.freeze({PG:['SG'], SG:['PG'], SF:['PF'], PF:['SF','C'], C:['PF']});
  const ALIASES = Object.freeze({
    'POINT GUARD': 'PG',
    'SHOOTING GUARD': 'SG',
    'SMALL FORWARD': 'SF',
    'POWER FORWARD': 'PF',
    CENTER: 'C',
    CENTRE: 'C',
  });

  const escapeText = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
  const escLabel = value => typeof esc === 'function' ? esc(value) : escapeText(value);
  const escId = value => escapeText(value);
  const numberText = value => Number.isFinite(Number(value)) ? Math.round(Number(value)).toLocaleString('en-GB') : 'n/a';
  const scoreText = value => value === null || value === undefined ? 'n/a' : numberText(value);
  const playerKey = player => String(player?.playerId ?? player?.id ?? player?.name ?? 'player');
  // "27 Nov 2026, 06:58", the same style as every other timestamp on the page.
  const readableTime = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString('en-GB', {dateStyle: 'medium', timeStyle: 'short'}) : String(value); };
  const lineupRowId = player => `lineup-row-${playerKey(player).replace(/[^A-Za-z0-9_-]/g, '-')}`;

  function compactPlayerName(value){
    const parts = String(value || 'Player').trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) return parts[0] || 'Player';
    const suffix = /^(jr|sr|ii|iii|iv|v)\.?$/i.test(parts.at(-1)) ? ` ${parts.pop()}` : '';
    return `${parts[0].charAt(0)}. ${parts.at(-1)}${suffix}`;
  }

  function normalizeBasketballPosition(value){
    const raw = String(value ?? '').trim().toUpperCase();
    if (ALIASES[raw]) return {code:ALIASES[raw], label:ROLES[ALIASES[raw]], generic:false};
    const tokens = raw.split(/[\/\-\s]+/).filter(Boolean).map(token => ALIASES[token] || token);
    const code = tokens.find(token => SPECIFIC.has(token)) || (tokens.includes('G') ? 'G' : tokens.includes('F') ? 'F' : 'UN');
    return {code, label:ROLES[code], generic:!SPECIFIC.has(code)};
  }

  function basketballPositionCandidates(player){
    const values = [player?.position || player?.pos, player?.secondaryPosition];
    if (Array.isArray(player?.positions)) values.push(...player.positions);
    const real = [];
    for (const value of values) {
      const tokens = String(value ?? '').trim().toUpperCase().split(/[\/\-\s]+/).filter(Boolean);
      for (const token of tokens) {
        const alias = ALIASES[token] || token;
        if (SPECIFIC.has(alias)) real.push(alias);
        else if (GENERIC[alias]) real.push(...GENERIC[alias]);
      }
    }
    const primary = [...new Set(real)];
    const tactical = [...primary];
    for (const role of primary) for (const fallback of FALLBACKS[role] || []) if (!tactical.includes(fallback)) tactical.push(fallback);
    return tactical.length ? tactical : [];
  }

  function basketballStarterSlots(players){
    const slots = Object.fromEntries(ROLE_ORDER.map(role => [role, null]));
    const unassigned = [];
    const assignments = new Map();
    const place = (player, visited) => {
      const candidates = basketballPositionCandidates(player);
      for (const role of candidates) {
        if (visited.has(role)) continue;
        if (!slots[role]) {
          slots[role] = player;
          assignments.set(playerKey(player), role);
          return true;
        }
      }
      for (const role of candidates) {
        if (visited.has(role)) continue;
        visited.add(role);
        const occupant = slots[role];
        if (occupant && place(occupant, visited)) {
          slots[role] = player;
          assignments.set(playerKey(player), role);
          return true;
        }
      }
      return false;
    };
    for (const player of Array.isArray(players) ? players : []) {
      if (player.started !== true || player.played === false || player.availabilityStatus === 'did-not-play') continue;
      if (place(player, new Set())) continue;
      // Providers sometimes omit a usable position for a starter. Keep the
      // player on the five by placing them in the first open tactical slot;
      // this describes the lineup shape, not a change to their roster role.
      const openRole = ROLE_ORDER.find(role => !slots[role]);
      if (openRole) {
        slots[openRole] = player;
        assignments.set(playerKey(player), openRole);
      } else {
        unassigned.push(player);
      }
    }
    return {slots, unassigned, assignments};
  }

  function playerPicture(player){
    return typeof playerPic === 'function' ? playerPic(player.playerId, player.name, normalizeBasketballPosition(player.position || player.pos).code, 'xs') : '';
  }

  function basketballPlayerMarker(player, side, slot, selected){
    const role = normalizeBasketballPosition(player.position || player.pos);
    const tacticalRole = ROLE_ORDER.includes(slot) ? slot : role.code;
    const tacticalNote = tacticalRole !== role.code ? `, playing ${ROLES[tacticalRole]}` : '';
    const label = `${player.name || 'Player'}, ${role.label}${tacticalNote}, ${side} starter`;
    const id = playerKey(player);
    const available = player.played !== false && player.availabilityStatus !== 'did-not-play';
    const status = available ? 'starter' : 'unavailable';
    return `<button type="button" class="court-marker${selected ? ' is-selected' : ''}" data-blineup-player="${escId(id)}" aria-describedby="${escId(lineupRowId(player))}" data-blineup-row-target="${escId(lineupRowId(player))}" data-blineup-side="${escId(side)}" data-blineup-slot="${escId(tacticalRole)}" data-lineup-status="${status}" aria-expanded="${String(selected)}" aria-controls="basketball-lineup-inspector" aria-label="${escLabel(label)}"><span class="court-marker-role">${escLabel(tacticalRole)}</span><span class="court-marker-portrait">${playerPicture(player)}</span><b>${escLabel(compactPlayerName(player.name))}</b></button>`;
  }

  function courtRoleLabel(role){
    return `<span class="court-role" data-court-role="${role}" aria-hidden="true">${role}</span>`;
  }

  function renderCourtHalf(group, side, selectedPlayerId){
    const players = Array.isArray(group?.players) ? group.players : [];
    const {slots, unassigned} = basketballStarterSlots(players);
    const starterCount = ROLE_ORDER.reduce((count, role) => count + (slots[role] ? 1 : 0), 0);
    const labels = ROLE_ORDER.map(courtRoleLabel).join('');
    const markers = ROLE_ORDER.map(role => {
      const player = slots[role];
      return player ? basketballPlayerMarker(player, side, role, String(player.playerId) === String(selectedPlayerId)) : '';
    }).join('');
    const unassignedNames = unassigned.length
      ? `<div class="court-unassigned" data-court-unassigned="${escId(side)}"><span>Additional rotation</span><b>${unassigned.map(player => escLabel(player.name || 'Player')).join(', ')}</b></div>`
      : '';
    const incomplete = starterCount < ROLE_ORDER.length
      ? `<p class="court-incomplete">Provider lineup incomplete - ${starterCount}/5 role slots filled</p>`
      : '';
    return `<div class="court-half ${escId(side)}" data-side="${escId(side)}" aria-label="${escLabel(group?.team?.name || side)} starting lineup"><div class="court-team-label"><b>${escLabel(group?.team?.name || side)}</b><span>${side === 'away' ? 'Away' : 'Home'}</span></div>${labels}${markers}${unassignedNames}${incomplete}</div>`;
  }

  function basketballLineupInspector(data, selectedPlayerId){
    const groups = [
      {...(data?.home || {}), side:'home'},
      {...(data?.away || {}), side:'away'},
    ];
    const located = groups.flatMap(group => (group.players || []).map(player => ({player, group}))).find(row => String(row.player.playerId) === String(selectedPlayerId));
    if (!located) return '';
    const {player, group} = located;
    const role = normalizeBasketballPosition(player.position || player.pos);
    const assignment = basketballStarterSlots(group.players).assignments.get(String(player.playerId ?? player.id ?? player.name ?? ''));
    const tacticalNote = assignment && assignment !== role.code ? `; playing ${ROLES[assignment]}` : '';
    const counts = player.counts || {};
    const availability = player.played === false || player.availabilityStatus === 'did-not-play'
      ? `; ${player.notPlayedReason || 'Did not play'}`
      : '';
    const accessibleRole = assignment && assignment !== role.code ? `${role.label}, playing ${ROLES[assignment]}, Starter` : `${role.label}, ${player.started === true ? 'Starter' : 'Rostered'}`;
    return `<aside id="basketball-lineup-inspector" class="court-inspector" tabindex="-1" aria-live="polite"><div class="court-inspector-head"><div>${playerPicture(player)}<b>${escLabel(player.name || 'Player')}</b></div><span>${escLabel(group.team?.name || '')}, ${escLabel(role.label)}${escLabel(tacticalNote)}, ${player.started === true ? 'Starter' : 'Rostered'}${escLabel(availability)}</span><span class="sr-only">${escLabel(accessibleRole)}</span></div><dl><div><dt>MIN</dt><dd>${numberText(player.minutes)}</dd></div><div><dt>PTS</dt><dd>${numberText(player.points)}</dd></div><div><dt>REB</dt><dd>${numberText(counts.reb)}</dd></div><div><dt>AST</dt><dd>${numberText(counts.ast)}</dd></div><div><dt>3PM</dt><dd>${numberText(counts.tpm)}</dd></div></dl><button type="button" class="btn btn-sm" data-blineup-close="${escId(player.playerId)}">Close player details</button></aside>`;
  }

  function basketballLineupGroups(data){
    const groupFor = (side) => {
      const group = data?.[side] || {};
      const players = Array.isArray(group.players) ? group.players : [];
      const unavailable = players.filter(player => player.played === false || player.availabilityStatus === 'did-not-play');
      const unavailableKeys = new Set(unavailable.map(player => String(player.playerId ?? player.id ?? player.name ?? '')));
      return {
        side,
        team: group.team || {name: side === 'away' ? 'Away' : 'Home'},
        players,
        starters: players.filter(player => player.started === true && !unavailableKeys.has(String(player.playerId ?? player.id ?? player.name ?? ''))),
        bench: players.filter(player => player.started !== true && !unavailableKeys.has(String(player.playerId ?? player.id ?? player.name ?? ''))),
        unavailable,
      };
    };
    return {away: groupFor('away'), home: groupFor('home')};
  }

  function basketballTeamDetailColumn(group, side){
    const safeGroup = group || {team:{name: side === 'away' ? 'Away' : 'Home'}, players:[]};
    const players = Array.isArray(safeGroup.players) ? safeGroup.players : [];
    const grouped = safeGroup.starters && safeGroup.bench && safeGroup.unavailable
      ? safeGroup
      : basketballLineupGroups({[side]: safeGroup})[side];
    const assignments = basketballStarterSlots(players).assignments;
    const renderRows = (rows, label) => {
      const content = rows.length
        ? `<ul>${rows.map(player => {
          const key = playerKey(player);
          const real = normalizeBasketballPosition(player.position || player.pos);
          const tactical = assignments.get(key);
          const placement = tactical && tactical !== real.code ? `${tactical} / ${real.code}` : (tactical || real.code || 'Not assigned');
          const reason = player.notPlayedReason ? `; ${escLabel(player.notPlayedReason)}` : '';
          const status = player.played === false || player.availabilityStatus === 'did-not-play' ? 'unavailable' : player.started === true ? 'starter' : 'bench';
          const statusLabel = status === 'unavailable' ? (player.notPlayedReason || 'DNP') : status === 'starter' ? 'Starter' : 'Bench';
          const label = `${player.name || 'Player'}, ${real.label || 'position unknown'}, ${statusLabel}`;
          return `<li id="${escId(lineupRowId(player))}" data-blineup-row-player="${escId(key)}" data-lineup-status="${status}"><button type="button" class="lineup-roster-row" data-blineup-player="${escId(key)}" aria-controls="basketball-lineup-inspector" aria-label="${escLabel(label)}"><span class="lineup-player lineup-player--portrait"><span class="lineup-player-portrait">${playerPicture(player)}</span><b>${escLabel(player.name || 'Player')}</b></span><span class="lineup-meta"><span class="lineup-status-badge">${escLabel(statusLabel)}</span><span class="lineup-placement">${escLabel(placement)}${reason}</span></span></button></li>`;
        }).join('')}</ul>`
        : '<p class="lineup-empty">None reported</p>';
      return `<div class="lineup-group"><h4>${label} <span>${rows.length}</span></h4>${content}</div>`;
    };
    const teamName = safeGroup.team?.name || (side === 'away' ? 'Away' : 'Home');
    const sideLabel = side === 'away' ? 'Away' : 'Home';
    return `<section class="lineup-team-column lineup-team-column--${escId(side)}" data-lineup-team="${escId(side)}"><header class="lineup-team-column-head"><span class="lineup-side-badge">${sideLabel}</span><h3>${escLabel(teamName)}</h3></header>${renderRows(grouped.starters, 'Starters')}${renderRows(grouped.bench, 'Bench')}${renderRows(grouped.unavailable, 'Unavailable / DNP')}</section>`;
  }

  // The line layer uses the NBA's 94×50 court proportions. Keeping the
  // geometry in a viewBox means the key, arcs, and three-point joins scale
  // together instead of becoming distorted as the responsive card changes.
  function basketballCourtLines(){
    return `<svg class="court-lines" viewBox="0 0 94 50" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <rect class="court-svg-boundary court-boundary" x="0.5" y="0.5" width="93" height="49" />
      <line class="court-svg-midline court-midline" x1="47" y1="0.5" x2="47" y2="49.5" />
      <circle class="court-svg-center-circle court-center-circle" cx="47" cy="25" r="6" />
      <circle class="court-svg-center-dot" cx="47" cy="25" r="0.7" />
      <rect class="court-svg-key court-key" x="0.5" y="17" width="19" height="16" />
      <rect class="court-svg-key court-key" x="74.5" y="17" width="19" height="16" />
      <circle class="court-svg-free-throw-circle" cx="19.5" cy="25" r="6" />
      <circle class="court-svg-free-throw-circle" cx="74.5" cy="25" r="6" />
      <path class="court-svg-restricted" d="M5.25 21 A4 4 0 0 1 5.25 29" />
      <path class="court-svg-restricted" d="M88.75 21 A4 4 0 0 0 88.75 29" />
      <line class="court-svg-backboard court-backboard" x1="4" y1="22.5" x2="4" y2="27.5" />
      <line class="court-svg-backboard court-backboard" x1="90" y1="22.5" x2="90" y2="27.5" />
      <circle class="court-svg-hoop court-hoop" cx="5.25" cy="25" r="0.9" />
      <circle class="court-svg-hoop court-hoop" cx="88.75" cy="25" r="0.9" />
      <path class="court-svg-three-point-line court-three-point-line" d="M0.5 3 H14.2 M0.5 47 H14.2 M93.5 3 H79.8 M93.5 47 H79.8" />
      <path class="court-svg-three-point-arc court-arc court-corner-three" d="M14.2 3 A23.75 23.75 0 0 1 14.2 47 M79.8 3 A23.75 23.75 0 0 0 79.8 47" />
      <path class="court-svg-lane-mark" d="M7 15.5 V18.5 M12 15.5 V18.5 M7 31.5 V34.5 M12 31.5 V34.5 M82 15.5 V18.5 M87 15.5 V18.5 M82 31.5 V34.5 M87 31.5 V34.5" />
    </svg>`;
  }

  function basketballCourtLineup(data, selectedPlayerId){
    const away = renderCourtHalf(data?.away, 'away', selectedPlayerId);
    const home = renderCourtHalf(data?.home, 'home', selectedPlayerId);
    const selected = basketballLineupInspector(data, selectedPlayerId);
    const groups = basketballLineupGroups(data);
    const awayName = data?.away?.team?.name || 'Away';
    const homeName = data?.home?.team?.name || 'Home';
    const provider = data?.sourceMeta?.provider || data?.game?.selectedProvider || 'match feed';
    const fetchedAt = data?.sourceMeta?.fetchedAt || data?.game?.updatedAt || null;
    const freshness = fetchedAt ? `Updated ${escLabel(readableTime(fetchedAt))}` : 'Freshness unavailable';
    return `<div class="basketball-court-shell"><div class="lineup-toolbar"><div><b>Starting five</b><span class="lineup-toolbar-note">Roster position / tactical slot</span></div><button type="button" class="btn btn-quiet btn-sm" data-lineup-layout-toggle aria-pressed="false">Compact court</button></div><div class="lineup-data-context" role="note"><span>Source: <b>${escLabel(provider)}</b></span><span>${freshness}</span><span>Click a player on the court or roster to compare roles and box score.</span></div><div class="basketball-court basketball-court--horizontal" data-layout="horizontal" role="region" aria-label="Full court lineup">${basketballCourtLines()}<div class="court-scoreboard"><span>${escLabel(awayName)} - Away</span><b>${scoreText(data?.game?.awayScore)} - ${scoreText(data?.game?.homeScore)}</b><span>${escLabel(homeName)} - Home</span></div>${away}${home}</div>${selected}<div class="lineup-team-columns">${basketballTeamDetailColumn(groups.away, 'away')}${basketballTeamDetailColumn(groups.home, 'home')}</div></div>`;
  }

  return {normalizeBasketballPosition, basketballPositionCandidates, basketballStarterSlots, basketballPlayerMarker, basketballCourtLineup, basketballLineupInspector, basketballLineupGroups, basketballTeamDetailColumn};
});
