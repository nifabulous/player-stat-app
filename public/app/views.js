const MIN_VS = {football:3, basketball:6};
const oppName = id => TEAM_NAME[id];
const vsOf = p => state.vs === 'ALL' ? p : (p.vs[state.vs] || null);
const valOf = (p, key) => { const src = vsOf(p); return src && key in src.val ? src.val[key] : null; };
const fmtOrDash = (m, x) => x === null ? 'n/a' : m.fmt(x);
const vsCell = (p, m) => m.roles.includes(p.pos) ? fmtOrDash(m, valOf(p, m.key)) : 'n/a';
function renderVs(){
  const s = state.sport;
  const optionsKey = `${s}:${state.dataset[s]}`;
  for (const sel of document.querySelectorAll('.vsSel')) {
    if (sel.dataset.opts !== optionsKey) {
      sel.innerHTML = '<option value="ALL">All opponents (season)</option>'
        + TEAM_LIST[s].map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
      sel.dataset.opts = optionsKey;
    }
    sel.value = state.vs;
  }
}

function poolNote(s){
  if (state.pool === 'pos') return 'players in the same position';
  if (s === 'football') return 'all players for shared stats, and outfield players or goalkeepers for role-specific stats';
  return `all ${DATA.basketball.length} basketball players`;
}

function poolSeg(){
  return `<div class="seg" role="group" aria-label="Compare percentiles against">`
    + `<button type="button" data-pool="all" aria-pressed="${state.pool === 'all'}">All players</button>`
    + `<button type="button" data-pool="pos" aria-pressed="${state.pool === 'pos'}">Same position</button></div>`;
}

function radar(series, axes){
  const W = 440, H = 380, cx = 220, cy = 190, R = 108, n = axes.length;
  const ang = i => -Math.PI / 2 + i * 2 * Math.PI / n;
  const at = (i, f) => [cx + Math.cos(ang(i)) * R * f, cy + Math.sin(ang(i)) * R * f];
  const xy = ([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`;
  let g = '';
  for (const f of [.25, .5, .75, 1]) {
    g += `<polygon class="ring" points="${axes.map((_, i) => xy(at(i, f))).join(' ')}"/>`;
  }
  axes.forEach(([k, label], i) => {
    const [x, y] = at(i, 1);
    g += `<line class="spoke" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    const c = Math.cos(ang(i));
    const lx = cx + c * (R + 18), ly = cy + Math.sin(ang(i)) * (R + 18);
    const anchor = c > 0.3 ? 'start' : c < -0.3 ? 'end' : 'middle';
    g += `<text class="axis" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="middle">${esc(label)}</text>`;
  });
  for (const s of series) {
    const fr = s.vals.map(v => clamp(v, 0, 100) / 100);
    g += `<polygon class="shape" points="${fr.map((f, i) => xy(at(i, f))).join(' ')}" style="stroke:${s.color};fill:${s.color}"/>`;
    fr.forEach((f, i) => {
      const [x, y] = at(i, f);
      g += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" style="fill:${s.color}"/>`;
    });
  }
  const label = series.map(s => s.name).join(' and ');
  return `<svg class="radar" viewBox="0 0 ${W} ${H}" role="img" aria-label="Percentile radar for ${esc(label)}">${g}</svg>`;
}

function lineChart(series, labels, dec, caption = 'Six-season trend for'){
  const W = 580, H = 260, L = 48, RR = 26, T = 18, B = 34;
  const all = series.flatMap(s => s.values);
  let lo = Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo) * 0.12 || 1;
  lo = Math.max(0, lo - pad); hi = hi + pad;
  const X = i => L + i * (W - L - RR) / (labels.length - 1);
  const Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  let g = '';
  for (let k = 0; k <= 3; k++) {
    const v = lo + (hi - lo) * k / 3;
    const y = Y(v).toFixed(1);
    g += `<line class="grid" x1="${L}" x2="${W - RR}" y1="${y}" y2="${y}"/>`
       + `<text class="tick" x="${L - 8}" y="${y}" text-anchor="end" dominant-baseline="middle">${v.toFixed(dec)}</text>`;
  }
  labels.forEach((lab, i) => {
    g += `<text class="tick" x="${X(i).toFixed(1)}" y="${H - 10}" text-anchor="middle">${lab}</text>`;
  });
  // End labels move apart when two series finish at nearly the same height.
  const endY = series.map(s => Y(s.values.at(-1)));
  const byHeight = series.map((_, i) => i).sort((a, b) => endY[a] - endY[b]);
  byHeight.forEach((si, k) => { if (k && endY[si] - endY[byHeight[k - 1]] < 13) endY[si] = endY[byHeight[k - 1]] + 13; });
  series.forEach((s, si) => {
    const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
    g += `<path class="line" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1" d="${d}" style="stroke:${s.color}"/>`;
    s.values.forEach((v, i) => {
      const last = i === s.values.length - 1;
      g += `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${last ? 4.5 : 2.8}" style="fill:${s.color}"/>`;
      if (last) {
        g += `<text class="tick" x="${X(i).toFixed(1)}" y="${(endY[si] - 10).toFixed(1)}" text-anchor="middle" style="fill:${s.color};font-weight:700">${v.toFixed(dec)}</text>`;
      }
    });
  });
  const label = series.map(s => s.name).join(' and ');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(caption)} ${esc(label)}">${g}</svg>`;
}

function barRows(items, max, fmt){
  return `<div class="bars">` + items.map(it =>
    `<div class="brow"><span class="bname">${esc(it.name)}</span>`
    + `<div class="track"><span style="width:${(Math.max(0, it.value ?? 0) / max * 100).toFixed(1)}%"></span></div>`
    + `<b>${fmt(it.value)}</b></div>`).join('') + `</div>`;
}

/* ---- Players view ---- */

function filterRows(){
  const q = state.q.trim().toLowerCase();
  return DATA[state.sport].filter(p => {
    const src = vsOf(p);
    if (!src || (state.vs !== 'ALL' && src.min === 0)) return false;
    return (state.pos === 'ALL' || p.pos === state.pos) &&
      (state.team === 'ALL' || p.team === state.team) &&
      src.min >= state.minMin &&
      (!q || (p.name + ' ' + p.team).toLowerCase().includes(q));
  });
}

// Null values (no base to divide by) always sort to the end.
function sortRows(rows){
  const {key, dir} = state.sort;
  const get = p => {
    const src = vsOf(p);
    if (!src) return null;
    return key in src.val ? src.val[key] : p[key];
  };
  return rows.slice().sort((a, b) => {
    const x = get(a), y = get(b);
    if (x === y) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x > y ? 1 : -1) * dir;
  });
}

function sortTh(key, label, cls = ''){
  const on = state.sort.key === key, dir = state.sort.dir;
  const aria = on ? (dir > 0 ? 'ascending' : 'descending') : 'none';
  const arrow = on ? (dir > 0 ? ' ↑' : ' ↓') : '';
  return `<th class="${cls}" aria-sort="${aria}"><button class="sortbtn" type="button" data-k="${key}">${label}${arrow}</button></th>`;
}

function renderControls(){
  const s = state.sport, list = DATA[s];
  $('#pos').innerHTML = ['ALL', ...(s === 'football' ? FB_POS : BB_POS)].map(x =>
    `<button class="chip" type="button" data-pos="${x}" aria-pressed="${state.pos === x}">${x === 'ALL' ? 'All' : x}</button>`
  ).join('');
  const teams = TEAM_LIST[s].map(t => t.name);
  $('#team').innerHTML = '<option value="ALL">All teams</option>' + teams.map(t =>
    `<option value="${esc(t)}"${state.team === t ? ' selected' : ''}>${esc(t)}</option>`
  ).join('');
  const top = Math.max(...list.map(p => p.min));
  const mm = $('#minMin');
  mm.max = Math.ceil(top / 50) * 50;
  mm.value = state.minMin;
  $('#minMinOut').textContent = Number(state.minMin).toLocaleString('en-GB');
  $('#q').value = state.q;
  renderVs();
}

function renderPlayers(){
  renderHighlights();
  const s = state.sport, grp = groupOf(s), mk = MK[s];
  $('#grp').innerHTML = GROUPS[s].map(g =>
    `<button class="chip" type="button" data-grp="${g.id}" aria-pressed="${g.id === grp.id}">${g.label}</button>`
  ).join('');
  const active = [...grp.cols, ...(state.adv ? grp.adv : [])];
  const list = sortRows(filterRows());
  if (state.vs === 'ALL') {
    $('#count').textContent = `${list.length} of ${DATA[s].length} players`;
  } else {
    const played = DATA[s].filter(p => { const src = vsOf(p); return src && src.min > 0; }).length;
    $('#count').textContent = `${list.length} of ${played} players who played against ${oppName(state.vs)}`;
  }
  $('#cmpNote').textContent = state.compare.length >= 3
    ? 'Compare holds three players. Remove one to add another.' : '';
  if (!list.length) {
    $('#table').innerHTML = '<div class="empty">No players match these filters.'
      + '<button class="btn" type="button" data-clear="1">Clear filters</button></div>';
    return;
  }
  const head = `<tr class="grp"><th colspan="5">Player</th><th colspan="${active.length}">${esc(grp.label)}</th></tr>`
    + `<tr><th class="l">Compare</th>`
    + sortTh('name', 'Player', 'l') + sortTh('team', 'Team', 'l') + sortTh('pos', 'Pos', 'l') + sortTh('age', 'Age')
    + active.map(k => sortTh(k, mk[k].col)).join('') + `</tr>`;
  const body = list.map(p => {
    const on = state.compare.includes(p.id);
    const off = !on && state.compare.length >= 3;
    return `<tr>`
      + `<td class="l"><input type="checkbox" data-cmp="${p.id}" aria-label="Compare ${esc(p.name)}"${on ? ' checked' : ''}${off ? ' disabled' : ''}></td>`
      + `<td class="l"><span class="pcell">${playerPic(p.id, p.name, p.pos)}<button class="pname" type="button" data-open="${p.id}">${esc(p.name)}</button></span></td>`
      + `<td class="l">${esc(p.team)}</td>`
      + `<td class="l">${displayPos(p)}</td>`
      + `<td>${p.age ?? 'n/a'}</td>`
      + active.map(k => {
          const m = mk[k];
          return m.roles.includes(p.pos)
            ? `<td class="n">${fmtOrDash(m, valOf(p, k))}</td>`
            : `<td class="na">n/a</td>`;
        }).join('')
      + `</tr>`;
  }).join('');
  const lead = active[0];
  const mobileRows = list.map(p => {
    const on = state.compare.includes(p.id);
    const off = !on && state.compare.length >= 3;
    const value = lead && mk[lead].roles.includes(p.pos) ? fmtOrDash(mk[lead], valOf(p, lead)) : 'n/a';
    return `<div class="prow-m">${playerPic(p.id, p.name, p.pos, 'md')}`
      + `<div class="prow-m-main"><button class="pname" type="button" data-open="${p.id}">${esc(p.name)}</button>`
      + `<div class="club">${esc(p.team)}, ${displayPos(p)}</div></div>`
      + `<div class="prow-m-val"><b>${value}</b><small>${lead ? esc(mk[lead].col) : ''}</small></div>`
      + `<input type="checkbox" data-cmp="${p.id}" aria-label="Compare ${esc(p.name)}"${on ? ' checked' : ''}${off ? ' disabled' : ''}></div>`;
  }).join('');
  $('#table').innerHTML = `<div class="tableWrap desktop-table"><table class="grid-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`
    + `<div class="player-list mobile-list">${mobileRows}</div>`;
}

/* ---- Highlights ---- */
function fmtHighlight(h){ return h.key === 'pass' ? h.value.toFixed(1) + '%' : fmtInt(h.value); }
function renderHighlights(){
  const el = $('#highlights');
  if (!el) return;
  const items = PlayerViews.pickHighlights(DATA[state.sport] || [], state.sport);
  el.hidden = !items.length;
  el.innerHTML = items.map(h =>
    `<div class="hl hl--${h.tone}"><small>${esc(h.label)}</small><b>${esc(fmtHighlight(h))}</b><span class="hl-who">${playerPic(h.player.id, h.player.name, h.player.pos, 'sm')}<span>${esc(h.player.name)}<br>${esc(h.player.team)}</span></span></div>`
  ).join('');
}

/* ---- More menu ---- */
function setMoreOpen(open){
  const menu = document.getElementById('moreMenu');
  const btn = document.querySelector('[data-more-toggle]');
  if (!menu || !btn) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}
document.querySelector('[data-more-toggle]')?.addEventListener('click', () => {
  setMoreOpen(document.getElementById('moreMenu')?.hidden !== false);
});
document.addEventListener('click', e => {
  if (e.target.closest('#moreMenu [data-tab]')) { setMoreOpen(false); return; }
  if (!e.target.closest('.more')) setMoreOpen(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMoreOpen(false); });

/* ---- Search shortcut ---- */
function focusPlayerSearch(){
  if (!DATA) return;
  if (state.view !== 'players') { state.view = 'players'; renderAll(); }
  $('#q')?.focus();
}
$('#cmdk')?.addEventListener('click', focusPlayerSearch);
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); focusPlayerSearch(); }
});

/* ---- Colour theme ---- */
function currentTheme(){
  const explicit = document.documentElement.getAttribute('data-theme');
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function syncThemeToggle(){
  const dark = currentTheme() === 'dark';
  const btn = document.getElementById('themeToggle');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(dark));
  btn.textContent = dark ? 'Light mode' : 'Dark mode';
}
function toggleTheme(){
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('psl-theme', next); } catch (e) { /* private window or blocked storage: the choice applies for this page only */ }
  syncThemeToggle();
}
document.getElementById('themeToggle')?.addEventListener('click', toggleTheme);
syncThemeToggle();

/* ---- Teams view ---- */

function tsortTh(key, label, cls = ''){
  const on = state.tsort.key === key, dir = state.tsort.dir;
  const aria = on ? (dir > 0 ? 'ascending' : 'descending') : 'none';
  const arrow = on ? (dir > 0 ? ' ↑' : ' ↓') : '';
  return `<th class="${cls}" aria-sort="${aria}"><button class="sortbtn" type="button" data-tk="${key}">${label}${arrow}</button></th>`;
}

function sortTeams(list){
  const {key, dir} = state.tsort;
  const get = t => key === 'name' ? t.name : key === 'size' ? t.players.length : t.val[key];
  return list.slice().sort((a, b) => {
    const x = get(a), y = get(b);
    if (x === y) return a.name.localeCompare(b.name);
    if (x === null || x === undefined) return 1;
    if (y === null || y === undefined) return -1;
    return (x > y ? 1 : -1) * dir;
  });
}

const TILE_TONES = ['primary', 'secondary', 'tertiary', 'neutral'];
const TEAM_RADAR = {
  football: [['t_g', 'Goals'], ['t_sh', 'Shots'], ['t_pa', 'Passes'], ['t_pc', 'Pass %']],
  basketball: [['t_ppg', 'Scoring'], ['t_rpg', 'Rebounds'], ['t_apg', 'Assists'], ['t_tpmg', 'Threes']],
};
const POS_TONE = {FW:'var(--primary)', SF:'var(--primary)', PF:'var(--primary)', C:'var(--primary)', MF:'var(--secondary)', PG:'var(--secondary)', SG:'var(--secondary)', DF:'var(--tertiary)'};
const initialsOf = name => String(name).split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();

// Player pictures. ESPN headshots come from /api/player-photos, keyed by canonical player id.
// A player with no photo, or whose photo fails to load, shows initials on the position colour.
let PLAYER_PHOTOS = {};
function playerPic(id, name, pos, size = 'sm'){
  const url = (id && PLAYER_PHOTOS[id]) || '';
  const tone = POS_TONE[pos] || 'var(--oat)';
  return `<span class="pic pic-${size}${url ? '' : ' is-fallback'}" style="--tone:${tone}" aria-hidden="true">`
    + `<span class="pic-initials">${esc(initialsOf(name || '?'))}</span>`
    + (url ? `<img class="pic-img" src="${esc(url)}" alt="" loading="lazy" decoding="async">` : '')
    + '</span>';
}
function teamLogo(team, size = 'sm'){
  const name = team?.name || '?';
  const url = team?.logoUrl || '';
  return `<span class="team-logo team-logo-${size}${url ? '' : ' is-fallback'}" aria-hidden="true"><span class="team-logo-initials">${esc(initialsOf(name))}</span>${url ? `<img class="team-logo-img" src="${esc(url)}" alt="" loading="lazy" decoding="async">` : ''}</span>`;
}
// Image errors do not bubble, so the listener runs in the capture phase. A failed headshot drops back to initials.
document.addEventListener('error', event => {
  if (!(event.target instanceof HTMLImageElement)) return;
  if (event.target.classList.contains('pic-img')) event.target.closest('.pic')?.classList.add('is-fallback');
  if (event.target.classList.contains('team-logo-img')) event.target.closest('.team-logo')?.classList.add('is-fallback');
}, true);
async function loadPlayerPhotos(){
  try {
    const response = await fetch('/api/player-photos?sport=basketball');
    if (!response.ok) return;
    const body = await response.json();
    PLAYER_PHOTOS = body.photos || {};
    renderAll();
  } catch (error) {
    // Photos are optional. Initials stay in place when the request fails.
  }
}

// Percentile of a team's value among every team in the dataset. Same rule as pctOf (players).
function teamPctOf(t, key, list){
  const x = t.val[key];
  if (x === null || x === undefined) return null;
  const hi = TM[state.sport][key].hi !== false;
  const pool = list.filter(q => q.val[key] !== null && q.val[key] !== undefined);
  let below = 0, equal = 0;
  for (const q of pool) {
    const y = q.val[key];
    if (y < x) below++;
    else if (y === x) equal++;
  }
  const pctHi = (below + 0.5 * equal) / pool.length * 100;
  return hi ? pctHi : 100 - pctHi;
}

// Same radar as Compare, drawn for one team against the league.
function teamProfile(t, s){
  const axes = TEAM_RADAR[s].filter(([k]) => t.val[k] !== null && t.val[k] !== undefined);
  if (axes.length < 3) return '';
  const series = [{name: t.name, color: COLORS[0], vals: axes.map(([k]) => teamPctOf(t, k, TEAMS[s]) ?? 0)}];
  return `<div class="team-profile"><div>${radar(series, axes)}</div>`
    + `<div><h4>Percentile profile</h4><ul class="legend"><li style="--c:${COLORS[0]}">${esc(t.name)}</li></ul>`
    + `<p class="note">Each axis ranks ${esc(t.name)} among the ${TEAMS[s].length} ${s === 'football' ? 'clubs' : 'teams'} in this dataset. The middle ring is the median.</p></div></div>`;
}

function renderTeams(){
  const s = state.sport, grp = tgroupOf(s), tm = TM[s], mk = MK[s];
  $('#tgrp').innerHTML = TGROUPS[s].map(g =>
    `<button class="chip" type="button" data-tgrp="${g.id}" aria-pressed="${g.id === grp.id}">${g.label}</button>`
  ).join('');
  $('#teamNote').innerHTML = `${s === 'football'
    ? "Team totals add up every player in the squad. Per-match figures use each team's matches played."
    : "Team totals add up every player in the squad. Per-game figures use each team's games played."} ${heatLegend()}`;

  const cols = grp.cols;
  const sorted = sortTeams(TEAMS[s]);
  const head = `<tr>${tsortTh('name', 'Team', 'l')}${tsortTh('size', 'Players')}`
    + cols.map(k => tsortTh(k, tm[k].col)).join('') + `</tr>`;
  // Each stat column ranks every team in the dataset. Lower-is-better stats are not shaded.
  const bandByTeam = Object.fromEntries(cols.filter(k => tm[k].hi !== false).map(k => {
    const bands = PlayerViews.heatBands(TEAMS[s].map(t => t.val[k]));
    return [k, Object.fromEntries(TEAMS[s].map((t, i) => [t.id, bands[i]]))];
  }));
  const rows = sorted.map(t =>
    `<tr class="${t.id === state.teamSel ? 'sel' : ''}">`
    + `<td class="l"><span class="team-cell">${teamLogo(t)}<button class="pname" type="button" data-team="${t.id}">${esc(t.name)}</button></span></td>`
    + `<td>${t.players.length}</td>`
    + cols.map(k => `<td class="n${bandByTeam[k] ? bandClass(bandByTeam[k][t.id]) : ''}">${tm[k].fmt(t.val[k])}</td>`).join('')
    + `</tr>`).join('');
  $('#teamTable').innerHTML = `<div class="tableWrap"><table class="grid-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;

  // Ranked bars follow the table sort when it is a team stat, otherwise the first column of the group.
  const bk = (state.tsort.key in tm) ? state.tsort.key : cols[0];
  const bm = tm[bk];
  const max = Math.max(...sorted.map(t => Math.abs(t.val[bk] ?? 0)), 1e-9);
  $('#teamBars').innerHTML = `<h3>Ranked by ${esc(bm.label.toLowerCase())}</h3>`
    + barRows(sorted.map(t => ({name: t.name, value: t.val[bk]})), max, bm.fmt);

  // Team detail with roster
  const t = TEAMS[s].find(x => x.id === state.teamSel) || TEAMS[s][0];
  const tiles = (s === 'football' ? TEAM_TILES.football : TEAM_TILES.basketball).map((k, i) =>
    `<div class="stat stat--${TILE_TONES[i]}"><small>${tm[k].label}</small><b>${tm[k].fmt(t.val[k])}</b></div>`
  ).join('');
  const rc = ROSTER_COLS[s].map(k => mk[k]);
  const roster = [...t.players].sort((a, b) => b.min - a.min).map(p =>
    `<tr><td class="l"><span class="pcell">${playerPic(p.id, p.name, p.pos)}<button class="pname" type="button" data-open="${p.id}">${esc(p.name)}</button></span></td>`
    + `<td class="l">${displayPos(p)}</td>`
    + rc.map(m => `<td class="n">${cell(p, m).replace('n/a', '<span class="na">n/a</span>')}</td>`).join('')
    + `</tr>`).join('');
  $('#teamDetail').innerHTML = `
    <div class="phead" style="margin-bottom:14px">
      <div><h2>${esc(t.name)}</h2><p class="meta">${t.players.length} players, ${SPORT_NAME[s]}, ${esc(seasonFor(s))}</p></div>
    </div>
    <div class="tiles">${tiles}</div>
    ${teamProfile(t, s)}
    <div class="tableWrap"><table class="grid-table">
      <thead><tr><th class="l">Player</th><th class="l">Pos</th>${rc.map(m => `<th>${m.col}</th>`).join('')}</tr></thead>
      <tbody>${roster}</tbody>
    </table></div>`;
}

/* ---- Leaders view ---- */

function renderLeaders(){
  const s = state.sport;
  const defs = LEADERS[s];
  const L = defs.find(x => x.id === state.lstat) || defs[0];
  $('#lstat').innerHTML = defs.map(d =>
    `<button class="chip" type="button" data-lstat="${d.id}" aria-pressed="${d.id === L.id}">${d.label}</button>`
  ).join('');
  $('#lbasisWrap').innerHTML = `<div class="seg" role="group" aria-label="Basis">`
    + `<button type="button" data-lbasis="game" aria-pressed="${state.lbasis === 'game'}">Per ${s === 'football' ? 'match' : 'game'}</button>`
    + `<button type="button" data-lbasis="total" aria-pressed="${state.lbasis === 'total'}">Season total</button></div>`
    + (s === 'basketball' ? `<label class="leader-scope">Player pool<select id="lrookie" class="field" aria-label="Leader player pool"><option value="ALL"${state.lrookie !== 'rookies' ? ' selected' : ''}>All players</option><option value="rookies"${state.lrookie === 'rookies' ? ' selected' : ''}>Rookies only</option></select></label>` : '');

  const minG = state.vs === 'ALL' ? MIN_GAMES[s] : MIN_VS[s];
  const gamesOf = x => s === 'football' ? x.apps : x.gp;
  const rows = DATA[s].flatMap(p => {
    if (s === 'basketball' && state.lrookie === 'rookies' && p.rookie !== true) return [];
    const src = vsOf(p);
    if (!src || gamesOf(src) < minG) return [];
    const total = L.total(nanify(src));
    if (!Number.isFinite(total)) return [];
    return [{p, src, total, value: state.lbasis === 'game' ? total / gamesOf(src) : total}];
  }).sort((a, b) => (b.value - a.value) || a.p.name.localeCompare(b.p.name)).slice(0, 30);

  const fmtVal = state.lbasis === 'game' ? (s === 'football' ? fmt2 : fmt1) : fmtInt;
  const max = rows.length ? rows[0].value : 1;
  const rookieBadge = player => s === 'basketball' && player.rookie === true ? '<span class="rookie-badge">Rookie</span>' : '';
  const body = rows.map((r, i) =>
    `<tr><td class="rank">${i + 1}</td>`
    + `<td class="l"><span class="pcell">${playerPic(r.p.id, r.p.name, r.p.pos)}<button class="pname" type="button" data-open="${r.p.id}">${esc(r.p.name)}</button>${rookieBadge(r.p)}</span></td>`
    + `<td class="l">${esc(r.p.team)}</td><td class="l">${displayPos(r.p)}</td>`
    + `<td>${gamesOf(r.src)}</td>`
    + `<td class="n">${fmtVal(r.value)}</td>`
    + `<td class="l"><div class="track" style="min-width:200px"><span style="width:${(r.value / max * 100).toFixed(1)}%"></span></div></td>`
    + `</tr>`).join('');
  if (!rows.length) {
    const rookieNote = s === 'basketball' && state.lrookie === 'rookies' && !DATA[s].some(player => player.rookie !== null)
      ? 'Rookie classification is not available for this dataset yet.'
      : `No players have at least ${minG} ${s === 'football' ? 'matches' : 'games'}${state.vs === 'ALL' ? '' : ' against ' + esc(oppName(state.vs))} in this dataset yet.`;
    $('#leaders').innerHTML = `<div class="empty">${rookieNote}</div>`;
    return;
  }
  const unit = state.lbasis === 'game' ? (s === 'football' ? 'per match' : 'per game') : 'season total';
  const poolLabel = s === 'basketball' && state.lrookie === 'rookies' ? ' rookies only' : '';
  $('#leaders').innerHTML = `
    <p class="count">${L.label}, ${unit}.${poolLabel} Top 30 among players with at least ${minG} ${s === 'football' ? 'matches' : 'games'}${state.vs === 'ALL' ? '' : ' against ' + esc(oppName(state.vs))}.</p>
    <div class="tableWrap desktop-table"><table class="grid-table">
      <thead><tr><th>#</th><th class="l">Player</th><th class="l">Team</th><th class="l">Pos</th>
        <th>${s === 'football' ? 'Matches' : 'Games'}</th><th>${L.label}</th><th class="l">Leader bar</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div>
    <div class="player-list" aria-label="Leaders">${rows.map((r, i) =>
      `<div class="prow-m"><span class="rank-m">${i + 1}</span>`
      + `${playerPic(r.p.id, r.p.name, r.p.pos, 'md')}`
      + `<div class="prow-m-main"><button class="pname" type="button" data-open="${r.p.id}">${esc(r.p.name)}</button>`
      + `<small>${esc(r.p.team)}, ${displayPos(r.p)} ${rookieBadge(r.p)}</small></div>`
      + `<div class="prow-m-val"><b>${fmtVal(r.value)}</b><small>${gamesOf(r.src)} ${s === 'football' ? 'matches' : 'games'}</small></div></div>`).join('')}</div>`;
}

/* ---- Profile ---- */

// Columns of the per-opponent card. Football columns depend on role; the season row uses the same columns.

