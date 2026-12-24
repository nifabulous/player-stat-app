(function exposeControls(root, factory){
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLControls = api;
})(typeof window === 'object' ? window : null, function(root){
  'use strict';

  const SEARCH_LIMIT = 8;
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const WEEKDAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  function normalize(value){
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function filterOptions(options, query){
    const term = normalize(query);
    if (!term) return options.slice();
    const matches = options.filter(option => normalize(`${option.label} ${option.value}`).includes(term));
    const all = options.filter(option => option.value === 'ALL' || option.value === 'all');
    return [...all, ...matches.filter(option => !all.includes(option))];
  }

  function shouldSearch({searchable = false, optionCount = 0} = {}){
    return searchable === true || optionCount > SEARCH_LIMIT;
  }

  function parseDate(value){
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
    const [year, month, day] = String(value).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
  }

  function dateKey(date){
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
  }

  function readableDate(value){
    const date = parseDate(value);
    return date ? date.toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'}) : '';
  }

  function formatRangeLabel(from, to){
    if (!from && !to) return 'Any date';
    if (from && !to) return `From ${readableDate(from)}`;
    if (!from && to) return `Until ${readableDate(to)}`;
    return `${readableDate(from)} to ${readableDate(to)}`;
  }

  if (!root || !root.document) return {filterOptions, shouldSearch, formatRangeLabel};

  const document = root.document;
  const selectStates = new WeakMap();
  const rangeStates = new WeakMap();
  let nextId = 0;

  function optionData(select){
    return [...select.options].map(option => ({
      value: option.value,
      label: option.textContent.trim(),
      disabled: option.disabled,
      selected: option.selected,
    }));
  }

  function closeSelect(state){
    state.menu.hidden = true;
    state.trigger.setAttribute('aria-expanded', 'false');
    state.shell.classList.remove('is-open');
  }

  function closeAllSelects(except = null){
    document.querySelectorAll('.select-shell.is-open').forEach(shell => {
      const select = shell.querySelector('select');
      const state = select && selectStates.get(select);
      if (state && state !== except) closeSelect(state);
    });
  }

  function selectedOption(state){
    return optionData(state.select).find(option => option.value === state.select.value) || optionData(state.select)[0];
  }

  function renderSelectMenu(state){
    const options = optionData(state.select);
    const searchable = shouldSearch({searchable: state.select.dataset.searchable === 'true', optionCount: options.length});
    state.searchable = searchable;
    state.menu.innerHTML = '';
    if (searchable) {
      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'select-search';
      search.placeholder = 'Search options';
      search.setAttribute('aria-label', `Search ${state.label}`);
      search.autocomplete = 'off';
      search.value = state.query || '';
      search.addEventListener('input', () => {
        state.query = search.value;
        renderSelectMenu(state);
        const next = state.menu.querySelector('.select-search');
        next?.focus();
        next?.setSelectionRange(next.value.length, next.value.length);
      });
      state.menu.append(search);
    }
    const list = document.createElement('div');
    list.className = 'select-options';
    const visible = filterOptions(options, state.query);
    visible.forEach(option => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'select-option';
      item.dataset.value = option.value;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.value === state.select.value));
      item.disabled = option.disabled;
      item.textContent = option.label;
      item.addEventListener('click', () => {
        if (item.disabled) return;
        state.select.value = option.value;
        state.query = '';
        // Close and refocus first: a change rebuilds an open menu, which would drop focus to the page.
        closeSelect(state);
        state.trigger.focus();
        state.select.dispatchEvent(new root.Event('change', {bubbles:true}));
      });
      list.append(item);
    });
    if (!visible.length) {
      const empty = document.createElement('span');
      empty.className = 'select-empty';
      empty.textContent = 'No matching options';
      list.append(empty);
    }
    state.menu.append(list);
    if (!state.menu.hidden) positionMenu(state);
  }

  function positionMenu(state){
    const width = Math.max(220, Math.min(360, (root.innerWidth || document.documentElement.clientWidth) - 32));
    const edge = 16;
    const rect = state.trigger.getBoundingClientRect();
    state.menu.style.width = `${width}px`;
    if (rect.left + width > (root.innerWidth || document.documentElement.clientWidth) - edge) {
      state.menu.style.left = 'auto';
      state.menu.style.right = '0';
    } else {
      state.menu.style.left = '0';
      state.menu.style.right = 'auto';
    }
  }

  function syncSelect(state){
    const option = selectedOption(state);
    state.trigger.textContent = option?.label || 'Select an option';
    state.trigger.disabled = state.select.disabled;
    // The name replaces the button's text for a screen reader, so it has to carry the chosen value too.
    const label = state.select.getAttribute('aria-label') || state.label;
    state.trigger.setAttribute('aria-label', option ? `${label}: ${option.label}` : label);
    state.trigger.classList.toggle('is-placeholder', !option);
    if (!state.menu.hidden) renderSelectMenu(state);
  }

  function openSelect(state){
    if (state.select.disabled) return;
    closeAllSelects(state);
    state.menu.hidden = false;
    state.trigger.setAttribute('aria-expanded', 'true');
    state.shell.classList.add('is-open');
    renderSelectMenu(state);
    const search = state.menu.querySelector('.select-search');
    if (search) search.focus();
    else state.menu.querySelector('.select-option[aria-selected="true"]')?.focus();
  }

  function enhanceSelect(select){
    if (!select || selectStates.has(select)) return selectStates.get(select);
    const shell = document.createElement('span');
    shell.className = 'select-shell';
    select.parentNode?.insertBefore(shell, select);
    shell.append(select);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'select-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.id = `${select.id || 'select'}-trigger-${++nextId}`;
    const menu = document.createElement('div');
    menu.className = 'select-menu';
    menu.id = `${select.id || 'select'}-menu-${nextId}`;
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    trigger.setAttribute('aria-controls', menu.id);
    shell.prepend(trigger);
    shell.append(menu);
    select.classList.add('select-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    const state = {select, shell, trigger, menu, label: select.getAttribute('aria-label') || select.id || 'options', query:'', searchable:false};
    selectStates.set(select, state);
    trigger.addEventListener('click', () => state.menu.hidden ? openSelect(state) : closeSelect(state));
    trigger.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openSelect(state);
      } else if (event.key === 'Escape') closeSelect(state);
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { closeSelect(state); trigger.focus(); return; }
      const items = [...menu.querySelectorAll('.select-option:not(:disabled)')];
      const current = document.activeElement;
      const index = items.indexOf(current);
      if (event.key === 'ArrowDown' && items.length) { event.preventDefault(); items[Math.min(index + 1, items.length - 1)].focus(); }
      if (event.key === 'ArrowUp' && items.length) { event.preventDefault(); items[Math.max(index - 1, 0)].focus(); }
    });
    select.addEventListener('change', () => syncSelect(state));
    syncSelect(state);
    return state;
  }

  function enhanceRangePicker(host){
    if (!host || rangeStates.has(host)) return rangeStates.get(host);
    const state = {host, from: host.dataset.from || '', to: host.dataset.to || '', month: null, open:false};
    const initial = parseDate(state.from || state.to) || new Date();
    state.month = new Date(Date.UTC(initial.getUTCFullYear(), initial.getUTCMonth(), 1));
    rangeStates.set(host, state);
    host.classList.add('range-picker');
    host.innerHTML = '<button type="button" class="range-trigger" aria-haspopup="dialog" aria-expanded="false"></button>'
      + '<div class="range-popover" role="dialog" aria-label="Choose date range" hidden></div>';
    state.trigger = host.querySelector('.range-trigger');
    state.popover = host.querySelector('.range-popover');
    state.fromInput = document.createElement('input');
    state.toInput = document.createElement('input');
    for (const input of [state.fromInput, state.toInput]) { input.type = 'hidden'; input.className = 'range-value'; host.append(input); }
    state.fromInput.id = 'predictionEvalFrom';
    state.toInput.id = 'predictionEvalTo';
    const commit = ({notify = true} = {}) => {
      state.host.dataset.from = state.from;
      state.host.dataset.to = state.to;
      state.fromInput.value = state.from;
      state.toInput.value = state.to;
      if (notify) state.host.dispatchEvent(new root.CustomEvent('psl-range-change', {bubbles:true, detail:{from:state.from, to:state.to}}));
    };
    state.commit = commit;
    state.trigger.addEventListener('click', () => {
      state.open = !state.open;
      state.popover.hidden = !state.open;
      state.trigger.setAttribute('aria-expanded', String(state.open));
      host.classList.toggle('is-open', state.open);
      if (state.open) renderRange(state);
    });
    state.popover.addEventListener('click', event => {
      event.stopPropagation();
      const dateButton = event.target.closest('[data-range-date]');
      if (dateButton) {
        const value = dateButton.dataset.rangeDate;
        if (!state.from || state.to) { state.from = value; state.to = ''; }
        else if (value < state.from) { state.to = state.from; state.from = value; }
        else { state.to = value; }
        renderRange(state);
        if (state.from && state.to) { state.open = false; state.popover.hidden = true; host.classList.remove('is-open'); state.trigger.setAttribute('aria-expanded', 'false'); commit(); }
        return;
      }
      if (event.target.closest('[data-range-month="previous"]')) { state.month.setUTCMonth(state.month.getUTCMonth() - 1); renderRange(state); return; }
      if (event.target.closest('[data-range-month="next"]')) { state.month.setUTCMonth(state.month.getUTCMonth() + 1); renderRange(state); return; }
      if (event.target.closest('[data-range-clear]')) { state.from = ''; state.to = ''; renderRange(state); commit(); }
    });
    commit({notify:false});
    renderRange(state);
    return state;
  }

  function renderRange(state){
    state.trigger.textContent = formatRangeLabel(state.from, state.to);
    state.trigger.classList.toggle('is-placeholder', !state.from && !state.to);
    const year = state.month.getUTCFullYear(), month = state.month.getUTCMonth();
    const firstDay = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    let cells = '';
    for (let i = 0; i < firstDay; i++) cells += '<span class="range-day is-empty" aria-hidden="true"></span>';
    for (let day = 1; day <= days; day++) {
      const value = dateKey(new Date(Date.UTC(year, month, day)));
      const selected = value === state.from || value === state.to;
      const between = state.from && state.to && value > state.from && value < state.to;
      cells += `<button type="button" class="range-day${selected ? ' is-selected' : ''}${between ? ' is-between' : ''}" data-range-date="${value}" aria-pressed="${selected}">${day}</button>`;
    }
    state.popover.innerHTML = `<div class="range-head"><button type="button" class="range-month-step" data-range-month="previous" aria-label="Previous month">‹</button><strong>${MONTHS[month]} ${year}</strong><button type="button" class="range-month-step" data-range-month="next" aria-label="Next month">›</button></div>`
      + `<div class="range-weekdays">${WEEKDAYS.map(day => `<span>${day}</span>`).join('')}</div><div class="range-grid">${cells}</div>`
      + '<div class="range-foot"><span>Select a start and end date</span><button type="button" class="range-clear" data-range-clear>Clear</button></div>';
  }

  function refresh(){
    document.querySelectorAll('select.field, select[data-control]').forEach(enhanceSelect);
    document.querySelectorAll('[data-range-picker]').forEach(enhanceRangePicker);
  }

  document.addEventListener('click', event => {
    if (!event.target.closest('.select-shell')) closeAllSelects();
    if (!event.target.closest('.range-picker')) document.querySelectorAll('.range-picker.is-open').forEach(host => {
      const state = rangeStates.get(host);
      if (state) { state.open = false; state.popover.hidden = true; state.trigger.setAttribute('aria-expanded', 'false'); host.classList.remove('is-open'); }
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeAllSelects();
    document.querySelectorAll('.range-picker.is-open').forEach(host => {
      const state = rangeStates.get(host);
      if (state) { state.open = false; state.popover.hidden = true; state.trigger.setAttribute('aria-expanded', 'false'); host.classList.remove('is-open'); }
    });
  });
  const observer = new root.MutationObserver(records => {
    const selects = new Set();
    const ranges = new Set();
    records.forEach(record => {
      if (record.target.matches?.('select')) selects.add(record.target);
      record.addedNodes.forEach(node => {
        if (node.nodeType !== 1) return;
        if (node.matches?.('select.field, select[data-control]')) selects.add(node);
        node.querySelectorAll?.('select.field, select[data-control]').forEach(select => selects.add(select));
        if (node.matches?.('[data-range-picker]')) ranges.add(node);
        node.querySelectorAll?.('[data-range-picker]').forEach(host => ranges.add(host));
      });
    });
    selects.forEach(enhanceSelect);
    ranges.forEach(enhanceRangePicker);
    selects.forEach(select => { const state = selectStates.get(select); if (state) syncSelect(state); });
  });
  if (document.body) { refresh(); observer.observe(document.body, {subtree:true, childList:true}); }

  return {filterOptions, shouldSearch, formatRangeLabel, refresh, enhanceSelect, enhanceRangePicker};
});
