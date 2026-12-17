function renderPredictionLedgerReadout(){
  const data = state.predictionLedger;
  if (data?.loading) return '<details class="card prediction-method" open><summary>Selection ledger</summary><p class="note">Loading recorded selections and results…</p></details>';
  if (data?.error) return '<details class="card prediction-method"><summary>Selection ledger</summary><p class="note">Selection ledger is temporarily unavailable.</p></details>';
  if (!data?.data) return '';
  const totals = data.data.totals || {};
  const rows = (data.data.selections || []).slice(0, 25).map(selection => {
    const result = selection.latestResult;
    const status = result?.status || 'pending';
    return `<tr><td class="l">${esc(selection.market)} ${esc(selection.side)} ${predictionNumber(selection.line)}</td><td>${predictionNumber(selection.odds)}</td><td>${result ? esc(status) : 'Pending'}</td><td>${result?.profit == null ? 'n/a' : predictionNumber(result.profit)}</td></tr>`;
  }).join('') || '<tr><td colspan="4" class="l">No recorded selections yet.</td></tr>';
  const clv = data.data.clv || {};
  return `<details class="card prediction-method" open><summary>Selection ledger</summary><div class="tiles"><div class="tile"><div class="l">Selections</div><div class="v">${fmtInt(totals.selections || 0)}</div></div><div class="tile"><div class="l">Graded</div><div class="v">${fmtInt(totals.graded || 0)}</div></div><div class="tile"><div class="l">Profit</div><div class="v">${predictionNumber(totals.profit)}</div></div><div class="tile"><div class="l">ROI</div><div class="v">${predictionPercent(totals.roi)}</div></div><div class="tile"><div class="l">CLV</div><div class="v">${predictionPercent(clv.favorableRate)}</div></div></div><div class="tableWrap"><table class="grid-table"><thead><tr><th class="l">Selection</th><th>Odds</th><th>Status</th><th>Profit</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">Recorded recommendations are immutable; each backtest grade is retained as a revision. Pending selections are excluded from ROI. CLV summarizes the returned page when a pre-tip closing quote is available.</p></details>`;
}
