(function exposeCompetitionManager(root){
  'use strict';

  const state = {sport: null, competition: null, season: null, catalog: [], loading: false, error: null, catalogRequestToken: 0, scopeSyncToken: 0};
  const $ = selector => root.document.querySelector(selector);
  const esc = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function activeSport(){
    return root.document.querySelector('[data-sport][aria-pressed="true"]')?.dataset.sport || root.__PSL_INITIAL_SPORT__ || 'football';
  }

  function urlScope(){
    const params = new URLSearchParams(root.location.search);
    return {competition: params.get('competition'), season: params.get('season'), dataset: params.get('dataset')};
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
      : '<option value="">No competitions available</option>';
    const selected = selectedCompetition();
    state.competition = selected?.id || null;
    competition.value = state.competition || '';
    const seasons = seasonsFor(selected);
    if (!seasons.includes(state.season)) state.season = seasons[0] || null;
    season.innerHTML = seasons.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
    season.value = state.season || '';
    competition.disabled = state.loading || !state.catalog.length;
    season.disabled = state.loading || !seasons.length;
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
      const applied = await root.PSLSetCompetitionScope(state.competition, state.season);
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
    state.sport = sport;
    state.loading = true;
    state.error = null;
    render();
    try {
      const response = await root.fetch(`/api/competitions?sport=${encodeURIComponent(sport)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      state.catalog = body.competitions || [];
      state.competition = !preserveDataset && requested.competition && state.catalog.some(item => item.id === requested.competition) ? requested.competition : null;
      state.season = preserveDataset ? null : requested.season || null;
    } catch (error) {
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      state.catalog = [];
      state.error = error.message;
    } finally {
      if (requestToken !== state.catalogRequestToken || state.sport !== sport) return;
      state.loading = false;
      render();
      const explicitScope = Boolean(requested.competition || requested.season);
      if ((applyScope || explicitScope || (previousSport && previousSport !== sport)) && !preserveDataset && state.competition && typeof root.PSLSetCompetitionScope === 'function') {
        void syncUrl();
      }
    }
  }

  function bind(){
    $('#competitionPicker')?.addEventListener('change', event => {
      state.competition = event.target.value || null;
      state.season = null;
      render();
      void syncUrl();
    });
    $('#seasonPicker')?.addEventListener('change', event => {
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
