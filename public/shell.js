'use strict';

/* App shell behaviour. Renders the sidebar, phone bar, page header and section strip from the navigation
   model in shell-nav.js, and moves between destinations through the existing showView(). It reads the
   shared `state` from core.js and adds no routing of its own. Spec: docs/superpowers/specs/2026-12-20-ui-redesign-v2-design.md, section 5. */
(function exposeShell(root) {
  const Nav = root.PSLShellNav;
  if (!Nav) throw new Error('Player Stat Lab navigation model did not load');
  const doc = root.document;
  const byId = id => doc.getElementById(id);
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));

  const ICONS = {
    today: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
    watchlist: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9-5.3-2.9-5.3 2.9 1.1-5.9-4.3-4.1 5.9-.8z"/>',
    matches: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M12 6v12M3 12h18"/>',
    players: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
    teams: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    predictions: '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
    specialists: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    performance: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    research: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    system: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  };
  const icon = id => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${ICONS[id] || ''}</svg>`;

  const SIDEBAR_KEY = 'psl-sidebar';
  const compactQuery = root.matchMedia('(max-width: 1023px)');
  let lastSignature = '';
  let busyCount = 0;

  function currentCaps() {
    const sport = state.sport;
    const matchAvailable = (sport === 'basketball' && state.dataset.basketball === 'live') || (sport === 'football' && FOOTBALL.datasets.length > 0);
    return Nav.capabilities({
      sport,
      competition: state.competition,
      matchAvailable,
      pfRegistered: Boolean(doc.querySelector('[data-insights-section="pf"]')),
    });
  }

  const locationOf = () => ({view: state.view, predictionSection: state.predictionSection, insightsSection: state.insightsSection, sport: state.sport});

  const unreadChanges = () => root.PSLWatchlist?.unread().length || 0;

  /* ---- Rendering ---- */

  function navItem(item, activeId) {
    const current = item.id === activeId ? ' aria-current="page"' : '';
    // The number of players picked for comparison stays visible from every destination.
    const picked = item.id === 'players' ? state.compare.length : 0;
    const unread = item.id === 'watchlist' ? unreadChanges() : 0;
    const name = picked ? `${item.label}, ${picked} selected to compare` : unread ? `${item.label}, ${unread} new` : item.label;
    const badge = picked ? `<span class="nav-badge" aria-hidden="true">${picked}</span>` : unread ? `<span class="nav-badge nav-badge--new" aria-hidden="true">${unread}</span>` : '';
    return `<button type="button" class="nav-item"${unread ? ' data-new' : ''} data-shell-dest="${item.id}" title="${escapeHtml(name)}" aria-label="${escapeHtml(name)}"${current}>${icon(item.id)}<span class="nav-label">${escapeHtml(item.label)}</span>${badge}</button>`;
  }

  function renderSidebar(model, activeId) {
    byId('shellNav').innerHTML = model.map(group => `<div class="nav-group"><div class="nav-group-label">${escapeHtml(group.label)}</div>`
      + group.destinations.map(item => navItem(item, activeId)).join('') + '</div>').join('');
  }

  function renderPhone(model, activeId) {
    const items = model.flatMap(group => group.destinations);
    const {bar, more} = Nav.phoneBar(model);
    const byKey = id => items.find(item => item.id === id);
    const slot = id => {
      const item = byKey(id);
      return `<button type="button" data-shell-dest="${id}"${id === activeId ? ' aria-current="page"' : ''}>${icon(id)}<span>${escapeHtml(item.label)}</span></button>`;
    };
    const unread = more.includes('watchlist') ? unreadChanges() : 0;
    const moreActive = `${more.includes(activeId) ? ' aria-current="page"' : ''}${unread ? ` data-new aria-label="More, ${unread} new in Watchlist"` : ''}`;
    byId('phoneBar').innerHTML = bar.map(slot).join('')
      + `<button type="button" data-shell-more aria-haspopup="true" aria-expanded="false" aria-controls="moreSheet"${moreActive}>${icon('more')}<span>More</span></button>`;
    byId('moreSheet').innerHTML = more.map(id => navItem(byKey(id), activeId)).join('');
    byId('moreSheet').hidden = true;
  }

  function renderHead(model, active) {
    const item = model.flatMap(group => group.destinations).find(entry => entry.id === active.destination);
    byId('pageTitle').textContent = item ? item.label : 'Player Stat Lab';
    byId('pageSummary').textContent = item ? item.summary : '';
    doc.title = item ? `${item.label}, Player Stat Lab` : 'Player Stat Lab';
    const strip = byId('sectionNav');
    if (!item || item.sections.length < 2) { strip.hidden = true; strip.innerHTML = ''; return; }
    strip.innerHTML = item.sections.map(entry => {
      const count = entry.id === 'compare' && state.compare.length ? ` (${state.compare.length})` : '';
      return `<button type="button" data-shell-dest="${item.id}" data-shell-section="${entry.id}"${entry.id === active.section ? ' aria-current="page"' : ''}>${escapeHtml(entry.label)}${count}</button>`;
    }).join('');
    strip.hidden = false;
  }

  function showNotice(message) {
    const notice = byId('shellNotice');
    notice.textContent = message;
    notice.hidden = !message;
  }

  // Called from renderAll(). It may change state.view when the current location is not available
  // (for example a specialist link under EuroLeague), so it must run before views are shown.
  function sync() {
    // The competition and season pickers follow the app's sport, so they change in the same render as the
    // sport buttons and the content. They never show one sport's competitions under another sport's data.
    const manager = root.PSLCompetitionManager;
    if (manager && manager.state.sport && manager.state.sport !== state.sport) void manager.load(state.sport);
    const caps = currentCaps();
    let active = Nav.resolve(locationOf(), caps);
    if (!active.available) {
      if (active.destination === 'specialists') showNotice('The 3PM and Personal Fouls specialists are available for NBA competitions only.');
      state.view = 'players';
      active = Nav.resolve(locationOf(), caps);
    } else if (state.view !== 'players') showNotice('');
    const model = Nav.navModel(caps);
    void root.PSLWatchlist?.refresh();
    const signature = JSON.stringify([model, active.destination, active.section, state.compare.length, unreadChanges()]);
    if (signature === lastSignature) return;
    lastSignature = signature;
    renderSidebar(model, active.destination);
    renderPhone(model, active.destination);
    renderHead(model, active);
  }

  /* ---- Navigation ---- */

  function focusTitle() {
    byId('pageTitle')?.focus({preventScroll: true});
  }

  // The player drawer holds basketball data for the live dataset. Football and historical datasets keep the profile page.
  function canOpenPlayer() {
    return state.sport === 'basketball' && !String(state.dataset.basketball || '').startsWith('history:');
  }

  // The drawer module loads on first use, so a move elsewhere during that wait has to cancel the pending open.
  let playerRequest = 0;
  async function openPlayer(playerId, options) {
    const request = ++playerRequest;
    await root.PSLModuleLoader.loadAppModule('drawer');
    if (request !== playerRequest) return;
    root.PSLDrawer.open(playerId, options);
  }
  function dismissPlayer() {
    playerRequest++;
    root.PSLDrawer?.dismiss();
  }

  async function go(destinationId, sectionId) {
    const target = Nav.targetFor(destinationId, sectionId, currentCaps());
    if (!target) return;
    dismissPlayer();
    showNotice('');
    closeLayers();
    if (compactQuery.matches) setSidebar('collapsed');
    // Predictions need the live dataset. Selecting them from a historical dataset switches to live first, as the old tab did.
    if (target.view === 'predictions' && state.sport === 'basketball' && state.dataset.basketball !== 'live') {
      try {
        await ensureSportLoaded('basketball');
        if (state.dataset.basketball !== 'live') await setDataset('live', {historyMode: 'replace'});
      } catch (error) {
        byId('datasetMeta').textContent = `Could not load Basketball: ${error.message}`;
        return;
      }
    }
    // Set after the dataset hand-off, because switching dataset resets the prediction section.
    if (target.predictionSection) state.predictionSection = target.predictionSection;
    if (target.insightsSection) state.insightsSection = target.insightsSection;
    const transition = await showView(target.view, {scrollTop: true});
    if (transition && transition.updateCallbackDone) await transition.updateCallbackDone;
    // The AI Insights handler loads the data each section needs, the same as the old section tabs.
    if (target.view === 'insights' && typeof handleAiInsightsAction === 'function') handleAiInsightsAction({insightsSection: target.insightsSection});
    focusTitle();
  }

  /* ---- Sidebar ---- */

  function savedSidebar() {
    try { return root.localStorage.getItem(SIDEBAR_KEY) === 'collapsed' ? 'collapsed' : 'expanded'; } catch (error) { return 'expanded'; }
  }

  function setSidebar(mode, {persist = false} = {}) {
    const app = byId('app');
    app.dataset.sidebar = mode;
    const toggle = byId('sidebarToggle');
    toggle.setAttribute('aria-label', mode === 'expanded' ? 'Collapse navigation' : 'Expand navigation');
    toggle.querySelector('.sidebar-toggle-label').textContent = mode === 'expanded' ? 'Collapse' : 'Expand';
    byId('sidebarScrim').hidden = !(compactQuery.matches && mode === 'expanded');
    if (persist && !compactQuery.matches) {
      try { root.localStorage.setItem(SIDEBAR_KEY, mode); } catch (error) { /* private window or blocked storage: the choice applies for this page only */ }
    }
  }

  /* ---- Popovers: settings and the phone More sheet ---- */

  const layers = {
    settings: {button: () => byId('settingsToggle'), panel: () => byId('settingsPanel')},
    more: {button: () => doc.querySelector('[data-shell-more]'), panel: () => byId('moreSheet')},
    views: {button: () => byId('viewsToggle'), panel: () => byId('viewsPanel')},
  };

  function closeLayers({restoreFocus = false} = {}) {
    for (const layer of Object.values(layers)) {
      const panel = layer.panel();
      const button = layer.button();
      if (!panel || panel.hidden) continue;
      const hadFocus = panel.contains(doc.activeElement);
      panel.hidden = true;
      button?.setAttribute('aria-expanded', 'false');
      if (restoreFocus || hadFocus) button?.focus();
    }
  }

  function toggleLayer(name) {
    const layer = layers[name];
    const opening = layer.panel().hidden;
    closeLayers();
    if (!opening) return;
    layer.panel().hidden = false;
    layer.button()?.setAttribute('aria-expanded', 'true');
    if (name === 'more') layer.panel().querySelector('button')?.focus();
    if (name === 'views') root.PSLSavedViews.opened();
  }

  /* ---- Busy state: content is dimmed while a new competition or season scope loads ---- */

  function setBusy(busy) {
    busyCount = Math.max(0, busyCount + (busy ? 1 : -1));
    const main = byId('main');
    if (busyCount > 0) main.setAttribute('aria-busy', 'true'); else main.removeAttribute('aria-busy');
  }

  /* ---- Wiring ---- */

  doc.addEventListener('click', event => {
    const destination = event.target.closest('[data-shell-dest]');
    if (destination) { void go(destination.dataset.shellDest, destination.dataset.shellSection); return; }
    if (event.target.closest('[data-shell-more]')) { toggleLayer('more'); return; }
    if (event.target.closest('#settingsToggle')) { toggleLayer('settings'); return; }
    if (event.target.closest('#viewsToggle')) { toggleLayer('views'); return; }
    if (event.target.closest('#sidebarToggle')) { setSidebar(byId('app').dataset.sidebar === 'expanded' ? 'collapsed' : 'expanded', {persist: true}); return; }
    if (event.target.closest('#sidebarScrim')) { setSidebar('collapsed'); return; }
    // A panel can redraw itself while handling the click, which takes the clicked button off the page.
    if (event.target.isConnected && !event.target.closest('#settingsPanel, #moreSheet, #viewsPanel')) closeLayers();
  });

  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeLayers({restoreFocus: true});
    if (compactQuery.matches && byId('app').dataset.sidebar === 'expanded') setSidebar('collapsed');
  });

  // The unread count changes without a page render. Before the first render there is no menu to update.
  doc.addEventListener('psl-watchlist', () => { if (lastSignature) sync(); });

  compactQuery.addEventListener('change', () => setSidebar(compactQuery.matches ? 'collapsed' : savedSidebar()));
  setSidebar(compactQuery.matches ? 'collapsed' : savedSidebar());

  // On a phone the top bar has no room for the theme button, so it moves into the Settings panel.
  const phoneQuery = root.matchMedia('(max-width: 639px)');
  function placeThemeToggle() {
    const toggle = byId('themeToggle');
    const host = phoneQuery.matches ? byId('settingsPanel') : doc.querySelector('.topbar-end');
    if (toggle && host && toggle.parentElement !== host) host.appendChild(toggle);
  }
  phoneQuery.addEventListener('change', placeThemeToggle);
  placeThemeToggle();

  // First paint comes from the URL's sport, before any data request has returned.
  const initialSport = root.__PSL_INITIAL_SPORT__ === 'basketball' ? 'basketball' : 'football';
  const initialCaps = Nav.capabilities({sport: initialSport, competition: null, matchAvailable: true, pfRegistered: Boolean(doc.querySelector('[data-insights-section="pf"]'))});
  const initialModel = Nav.navModel(initialCaps);
  renderSidebar(initialModel, null);
  renderPhone(initialModel, null);

  root.PSLShell = {sync, go, setBusy, closeLayers, notice: showNotice, canOpenPlayer, openPlayer, dismissPlayer};
})(window);
