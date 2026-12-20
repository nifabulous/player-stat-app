/* ---- AI Insights Personal Fouls Specialist (odds-free): loaders and run action. The screen is the shared specialist workspace. ---- */

function renderPfSection(){
  return renderSpecialistWorkspace('pf');
}

async function loadAiPf({force = false} = {}){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const previous = state.aiPf || {};
  if (previous.loading && previous.season === season && !force) return;
  const token = ++state.aiPfRequestToken;
  const sameScope = previous.season === season;
  if (!sameScope) state.aiPfPerformance = null;
  state.aiPf = {...previous, season, data: sameScope ? previous.data : null, loading: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch(`/api/agents/pf?sport=basketball&season=${encodeURIComponent(season)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (token !== state.aiPfRequestToken || state.sport !== 'basketball' || (typeof seasonFor === 'function' && seasonFor('basketball') !== season)) return;
    state.aiPf = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/pf/performance?sport=basketball&season=${encodeURIComponent(season)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(perf => {
        if (perf && token === state.aiPfRequestToken && state.sport === 'basketball' && (typeof seasonFor !== 'function' || seasonFor('basketball') === season)) {
          state.aiPfPerformance = perf;
          renderAiInsights();
        }
      })
      .catch(() => {});
  } catch (error) {
    if (token !== state.aiPfRequestToken) return;
    state.aiPf = {...(state.aiPf || {}), season, loading: false, running: false, error: error.message};
  }
  renderAiInsights();
}

async function runAiPf(){
  if (state.sport !== 'basketball') return;
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const token = ++state.aiPfRequestToken;
  state.aiPf = {...(state.aiPf || {}), season, running: true, error: null};
  renderAiInsights();
  try {
    const response = await fetch('/api/agents/pf', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({sport:'basketball', season, horizonHours:24})});
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
    if (token !== state.aiPfRequestToken || state.sport !== 'basketball' || (typeof seasonFor === 'function' && seasonFor('basketball') !== season)) return;
    state.aiPf = {season, data: body, loading: false, running: false, error: null};
    fetch(`/api/agents/pf/performance?sport=basketball&season=${encodeURIComponent(season)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(perf => {
        if (perf && token === state.aiPfRequestToken && state.sport === 'basketball' && (typeof seasonFor !== 'function' || seasonFor('basketball') === season)) {
          state.aiPfPerformance = perf;
          renderAiInsights();
        }
      })
      .catch(() => {});
  } catch (error) {
    if (token !== state.aiPfRequestToken) return;
    state.aiPf = {...(state.aiPf || {}), season, running: false, error: error.message};
  }
  renderAiInsights();
}

function handleAiPfAction(d){ if (d.insightsPfRun !== undefined) { void runAiPf(); return true; } return false; }
