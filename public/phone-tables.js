'use strict';

/* Data tables as cards on a phone. Each cell is labelled with its column, and styles/phone-tables.css lays each row
   out as a card below 640px, so nothing scrolls sideways. Tables that are wider than a card can hold keep scrolling.
   a11y.js calls apply() after each render. Plan: docs/superpowers/plans/2026-12-24-ui-08-audit.md */
(function exposePhoneTables(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLPhoneTables = api;
})(typeof window === 'object' ? window : null, function factory(root) {
  const MAX_COLUMNS = 10; // More than this makes a card too long to scan.
  const WIDE_TEXT = 28; // A longer value takes the full width of the card.
  // Tables with their own phone layout, a column per season, or a grid whose columns are the point. A table with
  // data-cards-layout has its own card styles, so it may be any width.
  const SKIP = '.history-table,.prediction-table,.spec-table';

  // In the forecast cards these wait behind "All markets". The column the list is sorted by always shows.
  const MORE_MARKETS = new Set(['turnovers', 'blocks', 'pointsRebounds', 'assistsRebounds', 'stealsBlocks', 'firstQuarterPoints', 'personalFouls']);

  const text = node => (node?.textContent || '').trim().replace(/\s+/g, ' ');

  // Roles are written out because a table laid out as blocks can lose its meaning to a screen reader.
  const role = (node, name) => { if (!node.hasAttribute('role')) node.setAttribute('role', name); };

  function labelCards(table) {
    const wrap = table.closest('.tableWrap');
    if (!wrap) return false;
    wrap.removeAttribute('data-cards'); // A wrapper can be reused for a table that cards cannot hold.
    const own = table.getAttribute('data-cards-layout') !== null;
    if ((!own && table.matches(SKIP)) || table.querySelector('.perf-heat')) return false;
    const head = table.tHead?.rows.length === 1 ? [...table.tHead.rows[0].cells] : [];
    if (!head.length || (!own && head.length > MAX_COLUMNS) || head.some(cell => cell.colSpan > 1)) return false;
    const sections = [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])];
    // A cell that spans rows belongs to two cards at once, so such a table stays a table.
    if (sections.some(section => [...section.rows].some(row => [...row.cells].some(cell => cell.rowSpan > 1)))) return false;
    const sortable = head.some(cell => cell.querySelector('button'));
    // A header that sorts stays on screen as a row of buttons, without its arrow in the card labels.
    const labels = head.map(cell => (cell.querySelector('.sr-only') ? '' : text(cell).replace(/\s*[↑↓↕▲▼]$/, '')));
    wrap.setAttribute('data-cards', sortable ? 'sortable' : '');
    const keys = own ? head.map(cell => cell.querySelector('[data-pred-sort]')?.getAttribute('data-pred-sort') || '') : [];
    const sorted = own ? head.findIndex(cell => /scending$/.test(cell.getAttribute('aria-sort') || '')) : -1;
    role(table, 'table');
    head.forEach(cell => { role(cell, 'columnheader'); if (!cell.querySelector('button')) cell.setAttribute('data-plain', ''); });
    role(table.tHead.rows[0], 'row');
    for (const section of sections) {
      for (const row of section.rows) {
        role(row, 'row');
        let column = 0; // A cell that spans moves every later cell along.
        for (const cell of row.cells) {
          const label = labels[column] || '';
          if (keys[column]) cell.setAttribute('data-col', keys[column]);
          if (MORE_MARKETS.has(keys[column])) cell.setAttribute('data-more', '');
          if (column === sorted) cell.setAttribute('data-sorted', '');
          column += cell.colSpan;
          role(cell, cell.tagName === 'TH' ? 'rowheader' : 'cell');
          if (cell.hasAttribute('data-label')) continue;
          cell.setAttribute('data-label', cell.colSpan > 1 ? '' : label);
          if (cell.colSpan > 1 || text(cell).length > WIDE_TEXT) cell.setAttribute('data-wide', '');
        }
      }
    }
    return true;
  }

  function toggleMarkets(button) {
    const row = button.closest('tr');
    const open = row.getAttribute('data-markets') === null;
    if (open) row.setAttribute('data-markets', ''); else row.removeAttribute('data-markets');
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Fewer markets' : 'All markets';
  }

  const pure = {MAX_COLUMNS, labelCards, toggleMarkets};
  if (!root) return pure;

  const doc = root.document;
  doc.addEventListener('click', event => {
    const button = event.target.closest('[data-forecast-more]');
    if (button) toggleMarkets(button);
  });

  // The sort row is redrawn with its table, so it is scrolled back to the column in use.
  function showSorted(table) {
    const row = table.tHead?.rows[0];
    const cell = row && [...row.cells].find(item => /scending$/.test(item.getAttribute('aria-sort') || ''));
    if (cell && row.scrollWidth > row.clientWidth) row.scrollLeft = cell.offsetLeft - row.offsetLeft - 4;
  }

  const seen = new WeakSet();
  function layOut(table) {
    const first = !seen.has(table);
    seen.add(table);
    if (labelCards(table) && first) showSorted(table);
  }

  // The tables a page change touched: the ones inside what it added, and the one it added rows or cells to. An
  // unrelated change searches only its own nodes.
  const touched = records => new Set(records.flatMap(record => [...record.addedNodes])
    .filter(node => node.nodeType === 1)
    .flatMap(node => [...(node.matches('table') ? [node] : node.querySelectorAll('table')), node.closest('table')])
    .filter(Boolean));

  // With the change records, only the touched tables are laid out. Without them, every table is: once, at load.
  function apply(records) {
    if (!records) doc.querySelectorAll('.tableWrap table').forEach(layOut);
    else for (const table of touched(records)) if (table.closest('.tableWrap')) layOut(table);
  }
  return {...pure, apply};
});
