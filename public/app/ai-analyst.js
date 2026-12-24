/* ---- AI Insights Conversational Analyst ---- */

const ANALYST_PROMPTS = [
  'How are agents performing vs baseline?',
  'What are the top strategy opportunities and risks?',
  'Why did recent selections miss post-game?',
  'What injuries and readiness issues are open?',
  'Are there any approved bets right now?',
];

function renderAnalystSection(){
  if (state.sport !== 'basketball') {
    return '<div class="empty">Conversational Analyst currently supports basketball only. Switch to Basketball to ask questions about agent decisions, strategy, and edges.</div>';
  }
  const req = state.aiAnalyst || {messages: [], loading: false, error: null};
  const messages = Array.isArray(req.messages) ? req.messages : [];
  const chips = ANALYST_PROMPTS.map(prompt =>
    `<button class="btn" type="button" data-analyst-prompt="${esc(prompt)}">${esc(prompt)}</button>`
  ).join(' ');

  const thread = messages.length
    ? messages.map(m => {
        if (m.role === 'user') {
          return `<div class="card gap"><strong>You</strong><p>${esc(m.text)}</p></div>`;
        }
        const cites = Array.isArray(m.citations) && m.citations.length
          ? `<p class="note">Sources: ${m.citations.map(c => `${esc(c.label)} (${esc(c.detail)})`).join(', ')}</p>`
          : '';
        const lines = String(m.text || '').split('\n').map(line => `<p>${esc(line)}</p>`).join('');
        return `<div class="card gap"><div class="cardhead"><strong>Analyst</strong><span class="dataset-meta">${esc(m.intent || 'overview')}</span></div>${lines}${cites}</div>`;
      }).join('')
    : '<div class="empty">Ask a question about agent decisions, post-game misses, strategy opportunities, injuries, or approved bets.</div>';

  const statusNote = req.loading ? '<p class="note">Querying local research &amp; ledger data…</p>'
    : req.error ? `<p class="note">Analyst request failed: ${esc(req.error)}</p>` : '';

  return `
    <section class="card">
      <div class="cardhead"><h3>Conversational Analyst</h3><span class="dataset-meta">Grounded in app.db</span></div>
      <p class="note">Answers are grounded directly in local forecasts, frozen selections, agent decisions, injuries, and strategy reports.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0">${chips}</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
        <input id="aiAnalystInput" class="field" type="text" aria-label="Question for the analyst" placeholder="Ask about a player, strategy, post-game miss, or edge…" style="flex:1;min-width:220px" />
        <button class="btn" type="button" data-analyst-send="1"${req.loading ? ' disabled' : ''}>Ask analyst</button>
        <button class="btn" type="button" data-analyst-clear="1">Clear</button>
      </div>
      ${statusNote}
    </section>
    ${thread}`;
}

async function sendAnalystQuestion(rawText){
  const clean = String(rawText || '').trim();
  if (!clean) return;
  if (state.sport !== 'basketball') {
    state.aiAnalystRequestToken++;
    state.aiAnalystAbortController?.abort();
    state.aiAnalyst = {messages: [], season: null, loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
    return;
  }
  const season = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
  const sameSeason = state.aiAnalyst?.season === season;
  const baseMessages = sameSeason && Array.isArray(state.aiAnalyst?.messages) ? state.aiAnalyst.messages : [];
  state.aiAnalystAbortController?.abort();
  state.aiAnalystRequestToken++;
  const token = state.aiAnalystRequestToken;
  state.aiAnalystAbortController = typeof AbortController === 'undefined' ? null : new AbortController();
  const nextMessages = [...baseMessages, {role: 'user', text: clean}];
  state.aiAnalyst = {messages: nextMessages, season, loading: true, error: null};
  if (typeof renderAiInsights === 'function') renderAiInsights();
  try {
    const response = await fetch('/api/agents/chat', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({sport: 'basketball', season, question: clean}),
      signal: state.aiAnalystAbortController?.signal,
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `request failed (${response.status})`);
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (token !== state.aiAnalystRequestToken) return;
    if (state.sport !== 'basketball' || currentSeason !== season) {
      state.aiAnalyst = {messages: [], season: state.sport === 'basketball' ? currentSeason : null, loading: false, error: null};
      return;
    }
    state.aiAnalyst = {
      messages: [...nextMessages, {role: 'assistant', text: body.answer, citations: body.citations || [], intent: body.intent, generatedAt: body.generatedAt}],
      season,
      loading: false,
      error: null,
    };
    if (typeof renderAiInsights === 'function') renderAiInsights();
  } catch (error) {
    if (token !== state.aiAnalystRequestToken) return;
    const currentSeason = typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27';
    if (error.name === 'AbortError' || state.sport !== 'basketball' || currentSeason !== season) {
      state.aiAnalyst = {messages: state.sport === 'basketball' && currentSeason === season ? nextMessages : [], season: state.sport === 'basketball' ? currentSeason : null, loading: false, error: null};
      return;
    }
    state.aiAnalyst = {messages: nextMessages, season, loading: false, error: error.message};
    if (typeof renderAiInsights === 'function') renderAiInsights();
  }
}

function handleAiAnalystAction(d){
  if (d.analystSend !== undefined) {
    const input = typeof document !== 'undefined' ? document.getElementById('aiAnalystInput') : null;
    void sendAnalystQuestion(input?.value || '');
    return true;
  }
  if (d.analystPrompt !== undefined) {
    void sendAnalystQuestion(d.analystPrompt);
    return true;
  }
  if (d.analystClear !== undefined) {
    state.aiAnalystRequestToken++;
    state.aiAnalystAbortController?.abort();
    state.aiAnalyst = {messages: [], season: typeof seasonFor === 'function' ? seasonFor('basketball') : '2026/27', loading: false, error: null};
    if (typeof renderAiInsights === 'function') renderAiInsights();
    return true;
  }
  return false;
}
