'use strict';

/* Watchlist store: the NBA players the user follows, the changes for them, and which changes are read. The list and the
   read changes stay in this browser. It loads with the shell so that the unread count shows on every page; the page
   itself is app/watchlist-view.js. Plan: docs/superpowers/plans/2026-12-24-ui-07-watchlist.md */
(function exposeWatchlist(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLWatchlist = api;
})(typeof window === 'object' ? window : null, function factory(root) {
  const LIST_KEY = 'psl-watchlist';
  const READ_KEY = 'psl-watchlist-read';
  const MAX_PLAYERS = 60;
  const FRESH_MS = 5 * 60_000;
  const RETRY_MS = 30_000;
  const FIRST_LOAD_DELAY_MS = 1500; // The page the user opened loads first.
  const ID = /^[A-Za-z0-9._:-]{1,200}$/;

  /* ---- Pure helpers ---- */

  function normalizeList(raw) {
    const seen = new Set();
    return (Array.isArray(raw) ? raw : []).filter(entry => {
      if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    }).slice(0, MAX_PLAYERS).map(entry => ({id: entry.id, name: String(entry.name || '').slice(0, 120) || 'Player', addedAt: Number.isFinite(Date.parse(entry.addedAt)) ? entry.addedAt : '1970-01-01T00:00:00.000Z'}));
  }

  // Unread means not shown on the Watchlist page yet, and newer than the moment the player was followed.
  function unreadIds(players, list, read) {
    const added = new Map(list.map(entry => [entry.id, Date.parse(entry.addedAt)]));
    return (players || []).filter(player => added.has(player.playerId))
      .flatMap(player => player.changes.filter(change => !read.has(change.id) && Date.parse(change.at) > added.get(player.playerId)).map(change => change.id));
  }

  // Changes for the followed players, newest first, each with its player.
  function changeFeed(players, list) {
    const ids = new Set(list.map(entry => entry.id));
    return (players || []).filter(player => ids.has(player.playerId))
      .flatMap(player => player.changes.map(change => ({...change, playerId: player.playerId, playerName: player.name})))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.playerName.localeCompare(b.playerName) || a.id.localeCompare(b.id));
  }

  const pure = {MAX_PLAYERS, normalizeList, unreadIds, changeFeed};
  if (!root) return pure;

  /* ---- Browser store ---- */

  const doc = root.document;
  const storage = {
    read(key) { try { return JSON.parse(root.localStorage.getItem(key) || 'null'); } catch (error) { return null; } },
    write(key, value) { try { root.localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* private window or blocked storage: the list lasts for this page only */ } },
  };
  let list = normalizeList(storage.read(LIST_KEY));
  let read = new Set(Array.isArray(storage.read(READ_KEY)) ? storage.read(READ_KEY) : []);
  let started = false;
  const report = {status: 'idle', data: null, error: null, key: null, loadedAt: 0, token: 0};

  const announce = reason => doc.dispatchEvent(new root.CustomEvent('psl-watchlist', {detail: {reason}}));
  const has = id => list.some(entry => entry.id === id);
  const unread = () => unreadIds(report.data?.players, list, read);
  const season = () => (typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27');

  // Runs, injury reports and next games exist for the live NBA season only.
  const inScope = () => typeof state === 'object' && state.sport === 'basketball' && (!state.competition || state.competition === 'basketball:nba')
    && !String(state.dataset?.basketball || '').startsWith('history:');

  function saveList(next) {
    list = normalizeList(next);
    storage.write(LIST_KEY, list);
    paintButtons();
    announce('list');
    void refresh();
  }

  function toggle(id, name) {
    if (has(id)) { saveList(list.filter(entry => entry.id !== id)); return true; }
    if (!ID.test(id)) return false;
    if (list.length >= MAX_PLAYERS) { root.PSLShell?.notice(`You can follow up to ${MAX_PLAYERS} players. Stop following one to add another.`); return false; }
    saveList([...list, {id, name, addedAt: new Date().toISOString()}]);
    return true;
  }

  // Safe to call on every render: it asks the server only when the list changed or the last answer is old.
  async function refresh({force = false, now = false} = {}) {
    if (now) started = true;
    if (!started || !list.length || !inScope()) return;
    const ids = list.map(entry => entry.id).sort().join(',');
    const key = `${season()}|${ids}`;
    const fresh = report.key === key && (report.status === 'loading' || Date.now() - report.loadedAt < (report.status === 'ready' ? FRESH_MS : RETRY_MS));
    if (fresh && !force) return;
    const token = ++report.token;
    Object.assign(report, {status: 'loading', key, error: null});
    announce('loading');
    try {
      const response = await root.fetch(`/api/agents/player-changes?${new URLSearchParams({season: season(), players: ids})}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
      if (token !== report.token) return;
      Object.assign(report, {status: 'ready', data: body, loadedAt: Date.now()});
    } catch (error) {
      if (token !== report.token) return;
      // The last answer stays on screen with the error beside it.
      Object.assign(report, {status: 'error', error: error.message, loadedAt: Date.now()});
    }
    announce('data');
  }

  // Marks every change in the current answer as read. Older ids are dropped because the server no longer returns them.
  function markRead() {
    if (!report.data || !unread().length) return;
    read = new Set(changeFeed(report.data.players, list).map(change => change.id));
    storage.write(READ_KEY, [...read]);
    announce('read');
  }

  /* ---- Follow buttons ---- */

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));

  // One toggle button everywhere. Its name stays the same and aria-pressed carries the state.
  function button(id, name, {text = false} = {}) {
    return `<button type="button" class="watch-btn${text ? ' btn btn-sm' : ''}" data-watch="${escapeHtml(id)}" data-watch-name="${escapeHtml(name)}" aria-pressed="${has(id)}" aria-label="Follow ${escapeHtml(name)}" title="Follow">`
      + '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9-5.3-2.9-5.3 2.9 1.1-5.9-4.3-4.1 5.9-.8z"/></svg>'
      + `${text ? '<span>Follow</span>' : ''}</button>`;
  }

  function paintButtons() {
    doc.querySelectorAll('[data-watch]').forEach(node => node.setAttribute('aria-pressed', String(has(node.dataset.watch))));
  }

  doc.addEventListener('click', event => {
    const node = event.target.closest('[data-watch]');
    if (node) toggle(node.dataset.watch, node.dataset.watchName);
  });
  // Another tab changed the list or read the changes.
  root.addEventListener('storage', event => {
    if (event.key !== LIST_KEY && event.key !== READ_KEY) return;
    list = normalizeList(storage.read(LIST_KEY));
    read = new Set(Array.isArray(storage.read(READ_KEY)) ? storage.read(READ_KEY) : []);
    paintButtons();
    announce('list');
    void refresh();
  });
  root.setTimeout(() => void refresh({now: true}), FIRST_LOAD_DELAY_MS);
  root.setInterval(() => { if (!doc.hidden) void refresh(); }, FRESH_MS);
  doc.addEventListener('visibilitychange', () => { if (!doc.hidden) void refresh(); });

  return {...pure, button, has, inScope, list: () => list.slice(), markRead, refresh, report: () => report, toggle, unread};
});
