(function exposeCompetitionManager(root){
  'use strict';

  const state = {sport: null, competition: null, season: null, catalog: [], loading: false, error: null};
  const $ = selector => root.document.querySelector(selector);
  const esc = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function activeSport(){
    return root.document.querySelector('[data-sport][aria-pressed="true"]')?.dataset.sport || root.__PSL_INITIAL_SPORT__ || 'football';
  }

  function urlScope(){
    const params = new URLSearchParams(root.location.search);
    return {competition: params.get('competition'), season: params.get('season')};
  }

  function seasonsFor(item){
    const year = new Date().getUTCFullYear();
    if (item?.seasonFormat === 'calendar-year') return [year, year - 1, year - 2].map(String);
    return [year, year - 1, year - 2].map(start => `${start}/${String((start + 1) % 100).padStart(2, '0')}`);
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

  function syncUrl(){
    const url = new URL(root.location.href);
    if (state.competition) url.searchParams.set('competition', state.competition);
    else url.searchParams.delete('competition');
    if (state.season) url.searchParams.set('season', state.season);
    else url.searchParams.delete('season');
    if (typeof root.PSLSetCompetitionScope === 'function') root.PSLSetCompetitionScope(state.competition, state.season);
    else root.history.replaceState(root.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    root.dispatchEvent(new CustomEvent('psl:scopechange', {detail: {sport: state.sport, competition: state.competition, season: state.season}}));
  }

  async function load(sport = activeSport()){
    const previousSport = state.sport;
    state.sport = sport;
    state.loading = true;
    state.error = null;
    render();
    try {
      const response = await root.fetch(`/api/competitions?sport=${encodeURIComponent(sport)}`);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
      state.catalog = body.competitions || [];
      const requested = urlScope();
      state.competition = requested.competition && state.catalog.some(item => item.id === requested.competition) ? requested.competition : null;
      state.season = requested.season || null;
    } catch (error) {
      state.catalog = [];
      state.error = error.message;
    } finally {
      state.loading = false;
      render();
      if (previousSport && previousSport !== sport && state.competition && typeof root.PSLSetCompetitionScope === 'function') {
        void root.PSLSetCompetitionScope(state.competition, state.season);
      }
    }
  }

  function bind(){
    $('#competitionPicker')?.addEventListener('change', event => {
      state.competition = event.target.value || null;
      state.season = null;
      render();
      syncUrl();
    });
    $('#seasonPicker')?.addEventListener('change', event => {
      state.season = event.target.value || null;
      syncUrl();
    });
    root.document.querySelectorAll('[data-sport]').forEach(button => button.addEventListener('click', () => void load(button.dataset.sport)));
  }

  const api = {load, render, state};
  root.PSLCompetitionManager = api;
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', () => { bind(); void load(); });
  else { bind(); void load(); }
})(window);
