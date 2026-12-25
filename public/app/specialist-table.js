/* Specialist projections table: one table with a pinned player column, availability beside the name,
   neutral probability heat, sortable numbers and an expandable details row. Rendering only; all data
   handling is in specialist-model.js. Plan: docs/superpowers/plans/2026-12-20-ui-04-specialists.md */

function specTeamsByName(){
  return new Map((typeof TEAM_LIST === 'object' && TEAM_LIST?.basketball ? TEAM_LIST.basketball : []).map(team => [team.name, team]));
}

// A run stored before the matchup was recorded does not say who is at home, so neither word is shown.
function specVenue(row){
  if (!row.matchup) return '';
  const away = String(row.matchup || '').split('@')[0]?.trim();
  return away && row.teamName === away ? 'at' : 'vs';
}

function specAvailability(row){
  const badge = PSLSpecialistModel.availabilityBadge(row.status);
  return badge ? `<span class="badge badge--${badge.tone}">${esc(badge.label)}</span>` : '';
}

function specPlayerCell(row){
  const pic = typeof playerPic === 'function' ? playerPic(row.playerId, row.playerName, row.position, 'sm') : '';
  const sub = [row.position, PSLSpecialistModel.nickname(row.teamName)].filter(value => value && value !== 'n/a').join(', ');
  return `<div class="spec-player">${pic}<div class="spec-player-text"><button type="button" class="spec-name" data-open="${esc(row.playerId)}">${esc(row.playerName)}</button>`
    + `${specAvailability(row)}<small>${esc(sub)}</small></div>${typeof PSLWatchlist === 'object' ? PSLWatchlist.button(row.playerId, row.playerName) : ''}<button type="button" class="spec-more" data-spec-row="${esc(row.key)}" aria-expanded="false" aria-label="Projection details for ${esc(row.playerName)}">▾</button></div>`;
}

function specCell(column, row, teams){
  const M = PSLSpecialistModel;
  if (column.id === 'player') return `<td class="spec-pin">${specPlayerCell(row)}</td>`;
  if (column.id === 'opponent') {
    const logo = typeof teamLogo === 'function' ? teamLogo(teams.get(row.opponentName) || {name: row.opponentName}, 'xs') : '';
    return `<td class="l"><span class="spec-opp">${logo}<span>${esc([specVenue(row), M.nickname(row.opponentName)].filter(Boolean).join(' '))}</span></span></td>`;
  }
  if (column.id === 'time') return `<td class="num">${esc(M.timeWat(row.scheduledAt))}</td>`;
  if (column.id === 'minutes') return `<td class="num">${M.num(row.minutes, 1)}</td>`;
  if (column.id === 'volume') return `<td class="num">${M.num(row.volume, 2)}</td>`;
  if (column.id === 'rate') return `<td class="num">${M.pct(row.rate)}</td>`;
  if (column.id === 'l5rate') return `<td class="num">${M.pct(row.l5.rate)}</td>`;
  if (column.id === 'expected') return `<td class="num"><strong>${M.num(row.expected, 2)}</strong></td>`;
  if (column.id === 'last5') return `<td class="l">${row.last5.length ? row.last5.map(value => `<span class="spec-chip">${esc(value)}</span>`).join('') : 'n/a'}</td>`;
  const probability = row.probs[column.probability];
  return `<td class="num heat heat-${M.heatStep(probability)}">${M.pct(probability)}</td>`;
}

function specDetail(agentKey, row, span){
  const M = PSLSpecialistModel;
  const report = row.report;
  const badge = M.availabilityBadge(row.status);
  const availability = report || badge || row.status === 'available'
    ? `<p>${badge ? esc(badge.label) : row.status === 'available' ? 'Available' : 'Status n/a'}${report?.comment ? `. ${esc(report.comment)}` : ''}</p>${report?.source ? `<p class="note">Source ${esc(report.source)}${report.observedAt ? `, checked ${esc(M.timeWat(report.observedAt))} WAT, ${esc(M.ageText(report.observedAt, Date.now()))}` : ''}</p>` : ''}`
    : '<p>No injury report on file.</p>';
  const reasons = row.reasons.length ? `<ul>${row.reasons.map(reason => `<li>${esc(reason.text)}</li>`).join('')}</ul>` : '<p>No signals for this projection.</p>';
  const d = row.diagnostics;
  const minutes = [d.conditionalMinutes !== null && `Minutes if playing ${M.num(d.conditionalMinutes, 1)}`, d.recentAppearanceRate !== null && `Played in ${M.pct(d.recentAppearanceRate)} of recent games`, d.participationProb !== null && `Chance of playing ${M.pct(d.participationProb)}`, d.rotationRole && `Role ${esc(d.rotationRole)}`].filter(Boolean);
  const ladder = Object.entries(row.probs).map(([threshold, value]) => `<li><span>${threshold}+</span><b>${M.pct(value)}</b></li>`).join('');
  const l5 = row.l5.made !== null && row.l5.attempts !== null ? `<p>${M.num(row.l5.made, 0)} of ${M.num(row.l5.attempts, 0)} three-pointers made, ${M.pct(row.l5.attempts ? row.l5.made / row.l5.attempts : row.l5.rate)}</p>` : '';
  const form = (row.last5.length || l5) ? `<section><h4>${esc(M.AGENTS[agentKey].formLabel)}</h4>${row.last5.length ? `<p>${row.last5.map(value => `<span class="spec-chip">${esc(value)}</span>`).join('')}</p>` : ''}${l5}</section>` : '';
  const teammates = row.beneficiaryOf.length ? `<section><h4>Teammate absences</h4><p>Projection lifted by ${row.beneficiaryOf.map(esc).join(', ')} being out.</p></section>` : '';
  return `<tr class="spec-detail"><td colspan="${span}"><div class="spec-detail-grid">`
    + `<section><h4>Why this projection</h4>${reasons}<details class="spec-diag"><summary>Diagnostics</summary><p>${row.reasonCodes.length ? row.reasonCodes.map(code => `<code>${esc(code)}</code>`).join(' ') : 'No codes'}</p></details></section>`
    + `<section><h4>Availability</h4>${availability}</section>`
    + `<section><h4>Minutes and role</h4>${minutes.length ? `<p>${minutes.join('. ')}</p>` : '<p>n/a</p>'}</section>`
    + `<section><h4>Probability by threshold</h4><ul class="spec-ladder">${ladder}</ul></section>${form}${teammates}</div></td></tr>`;
}

function renderSpecialistTable(agentKey, rows, columns, ui){
  const M = PSLSpecialistModel;
  const teams = specTeamsByName();
  const head = columns.map(column => {
    const active = ui.sort === column.sortKey;
    const aria = column.sortKey ? ` aria-sort="${active ? (ui.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"` : '';
    const label = column.sortKey
      ? `<button type="button" class="sortbtn" data-spec-sort="${column.sortKey}">${esc(column.label)}${active ? (ui.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>`
      : esc(column.label);
    return `<th class="${column.numeric ? 'num' : 'l'}${column.pinned ? ' spec-pin' : ''}" scope="col"${aria}>${label}</th>`;
  }).join('');
  if (!rows.length) return `<div class="empty-state"><strong>No players match</strong>Clear the search or choose another filter.</div>`;
  const body = rows.map(row => {
    const open = ui.expanded.has(row.key);
    const tr = `<tr class="spec-row${open ? ' is-open' : ''}${row.flags.excluded ? ' is-out' : ''}">${columns.map(column => specCell(column, row, teams)).join('')}</tr>`;
    return (open ? tr.replace('aria-expanded="false"', 'aria-expanded="true"') : tr) + (open ? specDetail(agentKey, row, columns.length) : '');
  }).join('');
  return `<div class="spec-table-wrap spec-${esc(ui.prefs.density)}"><table class="spec-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
