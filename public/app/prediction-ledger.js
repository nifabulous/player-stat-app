const LEDGER_STATUS = {pending: 'Pending', won: 'Won', lost: 'Lost', push: 'Push', void: 'Void'};

// Each figure repeats its column name, because the phone layout stacks the row and hides the header.
function predictionLedgerRow(selection){
  const result = selection.latestResult;
  const status = result?.status || 'pending';
  const player = selection.player && selection.playerId
    ? `<button type="button" class="pname" data-open="${esc(selection.playerId)}">${esc(selection.player)}</button>`
    : esc(selection.player || 'n/a');
  const market = esc(PSLPerfCharts.marketName(selection.market).toLowerCase());
  const pick = `${selection.side === 'over' ? 'Over' : 'Under'} ${predictionNumber(selection.line)} ${market}`;
  return `<tr><td class="l">${player}<small>${esc(selection.game || 'n/a')}, <span class="ledger-when">${healthDate(selection.scheduledAt)}</span></small></td><td class="l">${pick}</td>`
    + `<td data-label="Odds">${predictionNumber(selection.odds)}</td><td data-label="Status">${esc(LEDGER_STATUS[status] || status)}</td>`
    + `<td data-label="Profit">${result?.profit == null ? 'n/a' : predictionNumber(result.profit)}</td></tr>`;
}

function renderPredictionLedgerReadout(){
  const data = state.predictionLedger;
  if (data?.loading) return '<details class="card prediction-method" open><summary>Selection ledger</summary><p class="note">Loading recorded selections and results…</p></details>';
  if (data?.error) return '<details class="card prediction-method"><summary>Selection ledger</summary><p class="note">Selection ledger is temporarily unavailable.</p></details>';
  if (!data?.data) return '';
  const totals = data.data.totals || {};
  const rows = (data.data.selections || []).slice(0, 25).map(predictionLedgerRow).join('')
    || '<tr><td colspan="5" class="l">No recorded selections yet.</td></tr>';
  const clv = data.data.clv || {};
  const listed = Math.min(25, (data.data.selections || []).length);
  const tableNote = Number(totals.selections) > listed ? ` The table lists the ${listed} selections with the latest tip-off.` : '';
  return `<details class="card prediction-method" open><summary>Selection ledger</summary><div class="tiles"><div class="tile"><div class="l">Selections</div><div class="v">${fmtInt(totals.selections || 0)}</div></div><div class="tile"><div class="l">Graded</div><div class="v">${fmtInt(totals.graded || 0)}</div></div><div class="tile"><div class="l">Profit</div><div class="v">${predictionNumber(totals.profit)}</div></div><div class="tile"><div class="l">ROI</div><div class="v">${predictionPercent(totals.roi)}</div></div><div class="tile"><div class="l">CLV</div><div class="v">${predictionPercent(clv.favorableRate)}</div><div class="perf-sub">${fmtInt(clv.available || 0)} of ${fmtInt(totals.selections || 0)} with a closing price</div></div></div><div class="tableWrap"><table class="grid-table ledger-table"><thead><tr><th class="l">Player and game</th><th class="l">Selection</th><th>Odds</th><th>Status</th><th>Profit</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">Recorded recommendations are immutable; each backtest grade is retained as a revision. Pending selections are excluded from ROI. CLV is the share of selections that beat the closing price, across every recorded selection of the season that has one.${tableNote}</p></details>`;
}
