(function exposeCompetitionManager(root){
  'use strict';

  const state = {sport: null, competition: null, season: null, catalog: [], loading: false, error: null, catalogRequestToken: 0, scopeSyncToken: 0, selectionCount: 0};
  const $ = selector => root.document.querySelector(selector);
  const esc = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function activeSport(){
    return root.document.querySelector('[data-sport][aria-pressed="true"]')?.dataset.sport || root.__PSL_INITIAL_SPORT__ || 'football';
  }

  function urlScope(){
    const params = new URLSearchParams(root.location.search);
    return {competition: params.get('competition'), season: params.get('season'), dataset: params.get('dataset')};
  }

  // The catalog endpoint is slow, so the last answer per sport is kept and shown at once, then replaced.
  // Entries are only trusted when they have the same sport prefix, so one sport's list never shows under another.
  const CACHE_PREFIX = 'psl-competitions:';
  function readCachedCatalog(sport){
    try {
      const parsed = JSON.parse(root.localStorage.getItem(`${CACHE_PREFIX}${sport}`) || '[]');
      return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.id === 'string' && typeof item.label === 'string' && item.id.startsWith(`${sport}:`)) : [];
    } catch (error) { return []; }
  }
  function writeCachedCatalog(sport, catalog){
    try { root.localStorage.setItem(`${CACHE_PREFIX}${sport}`, JSON.stringify(catalog)); } catch (error) { /* storage is optional */ }
  }

  function seasonsFor(item){
    return Array.isArray(item?.seasons) ? item.seasons : [];
  }

  function selectedCompetition(){
    return state.catalog.find(item => item.id === state.competition) || state.catalog[0] || null;
  }

  function render(){
    const competition = $('#competitionPicker');
    const season = $('#seasonPicker');
    if (!competition || !season) return;
    competition.innerHTML = state.catalog.length
      ? state.catalog.map(item => `<option value="${esc(item.id)}">${esc(item.label)}${item.health ? ` (${esc(item.health.status)})` : ''}</option>`).join('')
      : `<option value="">${state.loading ? 'Loading competitions…' : 'No competitions available'}</option>`;
    const selected = selectedCompetition();
    state.competition = selected?.id || null;
    competition.value = state.competition || '';
    const seasons = seasonsFor(selected);
    if (!seasons.includes(state.season)) state.season = seasons[0] || null;
    season.innerHTML = seasons.length
      ? seasons.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join('')
      : `<option value="">${state.loading ? 'Loading seasons…' : 'No seasons available'}</option>`;
    season.value = state.season || '';
    // A cached or previously loaded catalog stays usable while it revalidates.
    competition.disabled = !state.catalog.length;
    season.disabled = !seasons.length;
    competition.title = state.error || '';
  }

  async function syncUrl(){
    const syncToken = ++state.scopeSyncToken;
    const url = new URL(root.location.href);
    if (state.competition) url.searchParams.set('competition', state.competition);
    else url.searchParams.delete('competition');
    if (state.season) url.searchParams.set('season', state.season);
    else url.searchParams.delete('season');
    if (typeof root.PSLSetCompetitionScope === 'function') {
      // Rows from the previous scope stay on screen until the new dataset arrives, so dim them meanwhile.
      root.PSLShell?.setBusy(true);
      let applied;
      try { applied = await root.PSLSetCompetitionScope(state.competition, state.season); } finally { root.PSLShell?.setBusy(false); }
      if (syncToken !== state.scopeSyncToken) return;
      if (applied === false) {
        const restored = urlScope();
        state.competition = restored.competition;
        state.season = restored.season;
        render();
      }
    } else root.history.replaceState(root.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    root.dispatchEvent(new CustomEvent('psl:scopechange', {detail: {sport: state.sport, competition: state.competition, season: state.season}}));
  }

  async function load(sport = activeSport(), {applyScope = false} = {}){
    const previousSport = state.sport;
    const requested = urlScope();
    const preserveDataset = requested.dataset === 'live' || String(requested.dataset || '').startsWith('history:');
    const requestToken = ++state.catalogRequestToken;
    const selectionAtStart = state.selectionCount;
    let touched = false;
    // Content stays marked busy until the app itself has switched to the new sport.
    if (previousSport && previousSport !== sport) root.PSLShell?.awaitSport(sport);
    state.sport = sport;
    state.loading = true;
    state.error = null;
    // Never show one sport's competitions under another sport's header while the new list loads.
    state.catalog = previousSport === sport ? state.catalog : readCachedCatalog(sport);
    render();
    try {
      const response = await root.fetch(`/api/competitions?sport=${encodeURIComponent(sport)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      state.catalog = body.competitions || [];
      writeCachedCatalog(sport, state.catalog);
      // A choice made from the cached list while this request was running wins over the URL.
      touched = state.selectionCount !== selectionAtStart;
      if (!touched) {
        state.competition = !preserveDataset && requested.competition && state.catalog.some(item => item.id === requested.competition) ? requested.competition : null;
        state.season = preserveDataset ? null : requested.season || null;
      } else if (!state.catalog.some(item => item.id === state.competition)) {
        state.competition = null;
        state.season = null;
      }
    } catch (error) {
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      // A cached or earlier catalog stays usable when revalidation fails. Only an empty catalog stays empty.
      state.error = error.message;
    } finally {
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      state.loading = false;
      render();
      const explicitScope = Boolean(requested.competition || requested.season);
      if (!touched && (applyScope || explicitScope || (previousSport && previousSport !== sport)) && !preserveDataset && state.competition && typeof root.PSLSetCompetitionScope === 'function') {
        void syncUrl();
      }
    }
  }

  function bind(){
    $('#competitionPicker')?.addEventListener('change', event => {
      state.selectionCount++;
      state.competition = event.target.value || null;
      state.season = null;
      render();
      void syncUrl();
    });
    $('#seasonPicker')?.addEventListener('change', event => {
      state.selectionCount++;
      state.season = event.target.value || null;
      void syncUrl();
    });
    root.document.querySelectorAll('[data-sport]').forEach(button => button.addEventListener('click', () => void load(button.dataset.sport)));
  }

  const api = {load, render, state};
  root.PSLCompetitionManager = api;
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', () => { bind(); void load(); });
  else { bind(); void load(); }
})(window);
