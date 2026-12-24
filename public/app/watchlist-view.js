/* Watchlist page, plus the change list that Today shows and the projection history in the player drawer. All figures
   come from /api/agents/player-changes through watchlist.js; nothing is calculated here except the difference between
   two shown figures. Plan: docs/superpowers/plans/2026-12-24-ui-07-watchlist.md */
const WATCH = {fresh: new Set(), open: false, showAll: false, query: '', undo: null};
const WATCH_FIRST = 8;
const WATCH_AGENTS = {'three-pm': {label: '3PM', expected: 'Expected 3PM', threshold: 'p2Plus', thresholdLabel: '2+ threes'}, pf: {label: 'Personal fouls', expected: 'Expected fouls', threshold: 'p4Plus', thresholdLabel: '4+ fouls'}};
const WATCH_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ---- Text ---- */

const watchStatus = status => (status === null ? 'Not on the injury report' : status === 'available' ? 'Available' : status === 'unknown' ? 'Status n/a' : PSLSpecialistModel.availabilityBadge(status).label);
// Africa/Lagos is UTC+1 all year.
const watchDay = iso => { const day = new Date(Date.parse(iso) + 3600000); return Number.isFinite(day.getTime()) ? `${day.getUTCDate()} ${WATCH_MONTHS[day.getUTCMonth()]}` : 'n/a'; };
const watchWhen = iso => `${watchDay(iso)}, ${PSLSpecialistModel.timeWat(iso)}`;
const watchGame = matchup => String(matchup || '').split('@').map(name => PSLSpecialistModel.nickname(name)).join(' at ') || 'n/a';

function watchMove(from, to, format){
  if (from === null || from === undefined || to === null || to === undefined) return `${format(from)} to <b>${format(to)}</b>`;
  const mark = to > from ? '<span class="delta-up" aria-hidden="true">▲</span>' : to < from ? '<span class="delta-down" aria-hidden="true">▼</span>' : '';
  return `${format(from)} to <b>${format(to)}</b> ${mark}`.trim();
}

function watchChangeText(change){
  const M = PSLSpecialistModel;
  if (change.kind === 'availability') return `<b>${esc(watchStatus(change.to))}</b>, was ${esc(watchStatus(change.from).toLowerCase())}`;
  const agent = WATCH_AGENTS[change.agent];
  const game = esc(watchGame(change.matchup));
  if (change.kind === 'removed') return `No longer projected for ${agent.label}, ${game}`;
  const moved = new Set(change.moved);
  const parts = [];
  if (moved.has('expected')) parts.push(`${agent.expected.toLowerCase().replace('3pm', '3PM')} ${watchMove(change.expected.from, change.expected.to, value => M.num(value, 1))}`);
  if (moved.has('minutes')) parts.push(`minutes ${watchMove(change.minutes.from, change.minutes.to, value => M.num(value, 1))}`);
  if (!parts.length) {
    // Only probabilities moved, so the largest move stands for them.
    const [name, value] = Object.entries(change.probabilities).sort((a, b) => Math.abs(b[1].to - b[1].from) - Math.abs(a[1].to - a[1].from))[0];
    parts.push(`chance of ${name.replace('p', '').replace('Plus', '+')} ${watchMove(value.from, value.to, M.pct)}`);
  }
  return `${agent.label}, ${game}: ${parts.join(', ')}`;
}

// One list for the page and for Today. `fresh` holds the ids that carry the New label.
function watchChangeList(changes, fresh, {names = true} = {}){
  return `<ol class="watch-changes">${changes.map(change => `<li><time datetime="${esc(change.at)}">${esc(watchWhen(change.at))}</time><div>`
    + `${names ? `<button type="button" class="spec-name" data-open="${esc(change.playerId)}">${esc(change.playerName)}</button> ` : ''}${fresh.has(change.id) ? '<span class="badge badge--caution">New</span> ' : ''}`
    + `<span class="watch-text">${watchChangeText(change)}</span>${change.comment ? `<small>${esc(change.comment)}</small>` : ''}</div></li>`).join('')}</ol>`;
}

/* ---- Page ---- */

function watchUpcoming(player, agent){
  const game = player.games[agent][0];
  return game && Date.parse(game.scheduledAt) > Date.now() ? game : null;
}

function watchFigure(player, agent, read, format){
  const game = watchUpcoming(player, agent);
  if (!game) return '<span class="watch-none">n/a</span>';
  const last = read(game.points.at(-1));
  const first = read(game.points[0]);
  const moved = game.points.length > 1 && format(first) !== format(last);
  return `<b>${format(last)}</b>${moved ? `<small>was ${format(first)}</small>` : ''}`;
}

function watchRow(entry, player, fresh){
  const M = PSLSpecialistModel;
  const known = (DATA.basketball || []).find(item => item.id === entry.id);
  const name = player?.name || entry.name;
  const pic = typeof playerPic === 'function' ? playerPic(entry.id, name, known?.pos, 'sm') : '';
  const who = `<td class="l" data-label="Player"><div class="watch-who">${PSLWatchlist.button(entry.id, name)}${pic}<div><button type="button" class="spec-name" data-open="${esc(entry.id)}">${esc(name)}</button><small>${esc(player?.team || known?.team || 'n/a')}</small></div></div></td>`;
  if (!player) return `<tr>${who}<td class="l" colspan="6">No NBA record for this player this season</td></tr>`;
  const badge = M.availabilityBadge(player.availability?.status);
  const next = player.nextGame;
  const latest = player.changes[0];
  const cells = [
    ['Availability', 'l', badge ? `<span class="badge badge--${badge.tone}">${esc(badge.label)}</span>` : player.availability ? esc(watchStatus(player.availability.status)) : 'Not listed'],
    ['Next game', 'l', next ? `${next.home ? 'vs' : 'at'} ${esc(M.nickname(next.opponent))}<small>${next.status === 'live' ? 'Live' : `${esc(watchWhen(next.scheduledAt))} WAT`}</small>` : 'n/a'],
    ['Minutes', '', watchFigure(player, 'three-pm', point => point.minutes, value => M.num(value, 1))],
    ['Expected 3PM', '', watchFigure(player, 'three-pm', point => point.expected, value => M.num(value, 1))],
    ['Expected fouls', '', watchFigure(player, 'pf', point => point.expected, value => M.num(value, 1))],
    ['Last change', 'l', latest ? `${esc(watchWhen(latest.at))}${player.changes.some(change => fresh.has(change.id)) ? '<small><span class="badge badge--caution">New</span></small>' : ''}` : 'None in 7 days'],
  ];
  return `<tr>${who}${cells.map(([label, side, html]) => `<td class="${side}" data-label="${label}">${html}</td>`).join('')}</tr>`;
}

function watchFindResults(){
  const needle = WATCH.query.trim().toLowerCase();
  if (needle.length < 2) return '';
  const matches = (DATA.basketball || []).filter(player => player.name.toLowerCase().includes(needle)).slice(0, 8);
  if (!matches.length) return `<p class="note">No NBA player matches ${esc(WATCH.query.trim())}.</p>`;
  return `<ul class="watch-found">${matches.map(player => `<li>${PSLWatchlist.button(player.id, player.name)}<span>${esc(player.name)}<small>${esc(player.team || 'n/a')}</small></span></li>`).join('')}</ul>`;
}

function watchFreshness(data){
  const M = PSLSpecialistModel;
  const at = iso => `${esc(watchWhen(iso))} WAT, ${esc(M.ageText(iso, Date.now()))}`;
  const parts = [data.injuriesCheckedAt ? `Injury report checked ${at(data.injuriesCheckedAt)}` : 'No injury report yet'];
  for (const [agent, label] of [['three-pm', '3PM specialist'], ['pf', 'Personal fouls specialist']]) if (data.specialists[agent]) parts.push(`${label} ran ${at(data.specialists[agent].completedAt)}`);
  return `${parts.join('. ')}.`;
}

function watchBody(list){
  const report = PSLWatchlist.report();
  const error = report.status === 'error' ? `<div class="empty">Could not load changes: ${esc(report.error)} <button type="button" class="btn btn-sm" data-watch-retry>Retry</button></div>` : '';
  if (!report.data) return error || '<div class="empty" role="status">Loading your players</div>';
  const players = new Map(report.data.players.map(player => [player.playerId, player]));
  const feed = PSLWatchlist.changeFeed(report.data.players, list);
  const shown = WATCH.showAll ? feed : feed.slice(0, WATCH_FIRST);
  const omitted = report.data.players.some(player => player.changesOmitted) || Object.values(report.data.specialists).some(item => item && !item.complete);
  const changes = `<section class="card gap" aria-labelledby="watchChanges"><h2 class="watch-heading" id="watchChanges" tabindex="-1">Changes in the last ${report.data.days} days</h2>`
    + (feed.length ? watchChangeList(shown, WATCH.fresh) : '<p class="note">Nothing has changed for these players.</p>')
    + (feed.length > WATCH_FIRST ? `<button type="button" class="btn btn-sm" data-watch-all aria-pressed="${WATCH.showAll}">${WATCH.showAll ? 'Show fewer' : `Show all ${feed.length}`}</button>` : '')
    + `<p class="note">${omitted ? 'There were too many changes to list, so the oldest are missing. ' : ''}A projection change is 1 minute, 0.1 expected or 3 points of probability between two runs.</p></section>`;
  const head = ['Player', 'Availability', 'Next game', 'Minutes', 'Expected 3PM', 'Expected fouls', 'Last change'].map((label, i) => `<th scope="col" class="${[0, 1, 2, 6].includes(i) ? 'l' : ''}">${label}</th>`).join('');
  const table = `<section class="gap" aria-labelledby="watchPlayers"><h2 class="watch-heading" id="watchPlayers">Players</h2><div class="spec-table-wrap watch-table"><table class="spec-table"><thead><tr>${head}</tr></thead><tbody>`
    + `${list.map(entry => watchRow(entry, players.get(entry.id) || null, WATCH.fresh)).join('')}</tbody></table></div>`
    + `<p class="note">Projections cover the next 24 hours of games, so they fill in as a game approaches. Not listed means the player is not on the injury report. ${watchFreshness(report.data)}</p></section>`;
  return error + changes + table;
}

function renderWatchlist(){
  const host = document.getElementById('watchlistContent');
  if (!host || state.view !== 'watchlist') return;
  if (!host.querySelector('[data-watch-body]')) {
    host.innerHTML = '<div class="watch-find"><label for="watchFind">Follow a player</label><input id="watchFind" class="field search" type="search" autocomplete="off" placeholder="Search NBA players"><div data-watch-found aria-live="polite"></div></div>'
      + '<div data-watch-undo role="status"></div><div data-watch-body></div>';
  }
  const list = PSLWatchlist.list().sort((a, b) => a.name.localeCompare(b.name));
  if (PSLWatchlist.report().data && !document.hidden) {
    for (const id of PSLWatchlist.unread()) WATCH.fresh.add(id);
    PSLWatchlist.markRead();
  }
  const active = document.activeElement;
  const body = host.querySelector('[data-watch-body]');
  const focus = body.contains(active) ? active.dataset.watch ? `[data-watch="${CSS.escape(active.dataset.watch)}"]` : active.dataset.open ? `[data-open="${CSS.escape(active.dataset.open)}"]` : active.hasAttribute('data-watch-all') ? '[data-watch-all]' : '#watchChanges' : null;
  body.innerHTML = list.length ? watchBody(list)
    : '<div class="empty-state"><strong>You are not following anyone yet</strong>Search above, or use the star beside a player in Specialists or in the player panel. Changes to their availability and projections then show here and in the menu.</div>';
  // Redrawn only when it changes, so that focus on Undo survives the refresh that follows.
  const undo = host.querySelector('[data-watch-undo]');
  if (undo.dataset.watchUndo !== (WATCH.undo?.id || '')) {
    undo.dataset.watchUndo = WATCH.undo?.id || '';
    undo.innerHTML = WATCH.undo ? `<p>Stopped following ${esc(WATCH.undo.name)}. <button type="button" class="btn btn-sm" data-watch-restore>Undo</button></p>` : '';
  }
  // A player who was just removed has no button to return to, so focus moves to Undo.
  if (focus) (body.querySelector(focus) || host.querySelector('[data-watch-restore]') || document.getElementById('watchFind')).focus({preventScroll: true});
}

// Called on every render: true while the page is shown. The New labels last for one visit.
function syncWatchlistPage(shown){
  if (!shown) { if (WATCH.open) Object.assign(WATCH, {open: false, showAll: false, undo: null, fresh: new Set()}); return; }
  WATCH.open = true;
  renderWatchlist();
  void PSLWatchlist.refresh({now: true});
}

/* ---- Today and the player drawer ---- */

function watchTodayBlock(){
  const list = PSLWatchlist.list();
  if (!list.length || !PSLWatchlist.inScope()) return '';
  const report = PSLWatchlist.report();
  const unread = new Set(PSLWatchlist.unread());
  const feed = PSLWatchlist.changeFeed(report.data?.players, list);
  const body = !report.data ? `<p class="note">${report.status === 'error' ? `Could not load changes: ${esc(report.error)}` : 'Loading changes'}</p>`
    : feed.length ? watchChangeList(feed.slice(0, 4), unread) : `<p class="note">Nothing has changed in ${report.data.days} days for the ${list.length} player${list.length === 1 ? '' : 's'} you follow.</p>`;
  return `<h2 class="today-heading">Watchlist</h2><section class="card" id="todayWatchlist">${body}<button type="button" class="btn btn-sm" data-shell-dest="watchlist">Open Watchlist${unread.size ? `, ${unread.size} new` : ''}</button></section>`;
}

function watchHistoryTable(player, agent){
  const M = PSLSpecialistModel;
  const game = player.games[agent][0];
  if (!game) return '';
  const {label, expected, threshold, thresholdLabel} = WATCH_AGENTS[agent];
  const rows = [...game.points].reverse().map(point => `<tr><td class="l">${esc(watchWhen(point.at))}</td><td>${M.num(point.minutes, 1)}</td><td>${M.num(point.expected, 2)}</td><td>${M.pct(point.probabilities[threshold])}</td></tr>`).join('');
  return `<h4>${label}, ${esc(watchGame(game.matchup))}, ${esc(watchDay(game.scheduledAt))}</h4><div class="drawer-table"><table class="spec-table"><thead><tr><th class="l" scope="col">Run, WAT</th><th scope="col">Minutes</th><th scope="col">${expected}</th><th scope="col">${thresholdLabel}</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function watchDrawerHistory(data){
  const player = data.players[0];
  if (!player) return '<p class="note">No NBA record for this player this season.</p>';
  const tables = watchHistoryTable(player, 'three-pm') + watchHistoryTable(player, 'pf');
  const changes = player.changes.slice(0, 5);
  return (changes.length ? watchChangeList(changes, new Set(), {names: false}) : `<p class="note">Nothing has changed in the last ${data.days} days.</p>`)
    + (tables || '<p class="note">No projections in the last week.</p>');
}

/* ---- Events ---- */

document.addEventListener('psl-watchlist', () => {
  if (state.view === 'watchlist') renderWatchlist();
  const today = document.getElementById('todayWatchlist');
  if (state.view === 'today' && today && !today.contains(document.activeElement)) renderToday();
});

// Runs before the store handles the click, so the name is still on the page for Undo.
document.addEventListener('click', event => {
  if (state.view !== 'watchlist') return;
  const star = event.target.closest('#watchlistContent [data-watch]');
  if (star) { WATCH.undo = PSLWatchlist.has(star.dataset.watch) ? {id: star.dataset.watch, name: star.dataset.watchName} : null; return; }
  if (event.target.closest('[data-watch-restore]')) {
    const {id, name} = WATCH.undo;
    WATCH.undo = null;
    PSLWatchlist.toggle(id, name);
    document.querySelector(`#watchlistContent [data-watch-body] [data-watch="${CSS.escape(id)}"]`)?.focus();
  } else if (event.target.closest('[data-watch-all]')) { WATCH.showAll = !WATCH.showAll; renderWatchlist(); }
  else if (event.target.closest('[data-watch-retry]')) void PSLWatchlist.refresh({force: true});
}, true);

document.addEventListener('input', event => {
  if (event.target.id !== 'watchFind') return;
  WATCH.query = event.target.value;
  document.querySelector('[data-watch-found]').innerHTML = watchFindResults();
});
