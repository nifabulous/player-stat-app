'use strict';

/* Saved views: a name for the current page and its filters. A saved view is the query string that view-state.js already
   writes, so opening one uses the same restore path as Back and Forward and there is no second routing scheme. The list
   stays in this browser. Plan: docs/superpowers/plans/2026-12-24-ui-07-watchlist.md */
(function exposeSavedViews(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLSavedViews = api;
})(typeof window === 'object' ? window : null, function factory(root) {
  const KEY = 'psl-saved-views';
  const MAX_VIEWS = 40;
  const MAX_NAME = 60;
  const MAX_QUERY = 2000;

  /* ---- Pure helpers ---- */

  // The open player panel is not part of a view, and the selected player matters only on the profile page.
  function cleanQuery(query) {
    const params = new URLSearchParams(query);
    params.delete('drawer');
    if (params.get('view') !== 'player') params.delete('player');
    params.sort();
    return params.toString();
  }

  const cleanName = name => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

  function normalizeViews(raw) {
    const seen = new Set();
    return (Array.isArray(raw) ? raw : []).flatMap(entry => {
      const name = cleanName(entry?.name);
      const query = typeof entry?.query === 'string' && entry.query.length <= MAX_QUERY ? cleanQuery(entry.query) : '';
      if (!name || !query || seen.has(query)) return [];
      seen.add(query);
      return [{name, query}];
    }).slice(0, MAX_VIEWS);
  }

  // Saving a view that is already saved renames it. A view that cannot be kept leaves the list as it was.
  function saveView(views, name, query) {
    const entry = {name: cleanName(name), query: cleanQuery(query)};
    if (!entry.name || !entry.query || entry.query.length > MAX_QUERY) return views;
    return views.some(view => view.query === entry.query) ? views.map(view => (view.query === entry.query ? entry : view)) : [...views, entry];
  }

  const pure = {MAX_VIEWS, cleanQuery, normalizeViews, saveView};
  if (!root) return pure;

  /* ---- Panel ---- */

  const doc = root.document;
  const byId = id => doc.getElementById(id);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
  let views = [];
  let message = '';

  function load() { try { views = normalizeViews(JSON.parse(root.localStorage.getItem(KEY) || 'null')); } catch (error) { views = []; } }
  function store(next, text) {
    views = normalizeViews(next);
    message = text;
    try { root.localStorage.setItem(KEY, JSON.stringify(views)); } catch (error) { message = `${text} This browser blocks storage, so it lasts for this page only.`; }
    render();
  }

  const currentQuery = () => cleanQuery(root.PlayerStatViewState.serializeViewState(state));
  function suggestedName() {
    const section = byId('sectionNav').hidden ? '' : doc.querySelector('#sectionNav [aria-current="page"]')?.textContent;
    return cleanName([byId('pageTitle').textContent, section].filter(Boolean).join(', '));
  }

  function render() {
    byId('viewsToggle').textContent = views.length ? `Saved views (${views.length})` : 'Saved views';
    const panel = byId('viewsPanel');
    if (panel.hidden) return;
    const query = currentQuery();
    const saved = views.find(view => view.query === query);
    const full = !saved && views.length >= MAX_VIEWS;
    panel.innerHTML = `<form data-views-form><label for="viewName">${saved ? 'Name of this view' : 'Save this page and its filters'}</label><div class="views-row">`
      + `<input id="viewName" class="field" type="text" maxlength="${MAX_NAME}" autocomplete="off" required value="${escapeHtml(saved ? saved.name : suggestedName())}"${full ? ' disabled' : ''}>`
      + `<button type="submit" class="btn btn-sm"${full ? ' disabled' : ''}>${saved ? 'Rename' : 'Save'}</button></div></form>`
      + `<p class="note" role="status">${escapeHtml(full ? `You have ${MAX_VIEWS} saved views. Delete one to save another.` : message)}</p>`
      + (views.length ? `<ul class="views-list">${views.map((view, i) => `<li><button type="button" class="views-open" data-view-open="${i}"${view === saved ? ' aria-current="true"' : ''}>${escapeHtml(view.name)}</button>`
        + `<button type="button" class="btn btn-sm" data-view-delete="${i}" aria-label="Delete ${escapeHtml(view.name)}">Delete</button></li>`).join('')}</ul>` : '');
  }

  // The shell opens and closes the panel with its other popovers.
  function opened() {
    message = '';
    load(); // Another tab may have changed the list.
    render();
    byId('viewName')?.select();
  }

  function open(view) {
    root.PSLShell.dismissPlayer();
    root.PSLShell.closeLayers();
    if (view.query !== currentQuery()) {
      root.history.pushState(null, '', `${root.location.pathname}?${view.query}`);
      root.dispatchEvent(new root.PopStateEvent('popstate'));
    }
    byId('pageTitle').focus({preventScroll: true});
  }

  doc.addEventListener('submit', event => {
    if (!event.target.matches('[data-views-form]')) return;
    event.preventDefault();
    const name = cleanName(byId('viewName').value);
    if (!name) return;
    const renamed = views.some(view => view.query === currentQuery());
    const next = saveView(views, name, currentQuery());
    store(next, next === views ? 'This page has too many filters to save.' : `${renamed ? 'Renamed to' : 'Saved as'} ${name}.`);
    byId('viewName').focus();
  });
  doc.addEventListener('click', event => {
    const opener = event.target.closest('[data-view-open]');
    if (opener) { open(views[Number(opener.dataset.viewOpen)]); return; }
    const remover = event.target.closest('[data-view-delete]');
    if (!remover) return;
    const index = Number(remover.dataset.viewDelete);
    store(views.filter((view, i) => i !== index), `Deleted ${views[index].name}.`);
    (doc.querySelector(`[data-view-delete="${Math.min(index, views.length - 1)}"]`) || byId('viewName')).focus();
  });

  load();
  byId('viewsToggle').textContent = views.length ? `Saved views (${views.length})` : 'Saved views';
  return {...pure, opened};
});
