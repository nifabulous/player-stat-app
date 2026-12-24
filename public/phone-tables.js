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
  // Tables with their own phone layout, a column per season, or a grid whose columns are the point.
  const SKIP = '.history-table,.prediction-table,.spec-table';

  const text = node => (node?.textContent || '').trim().replace(/\s+/g, ' ');

  // Roles are written out because a table laid out as blocks can lose its meaning to a screen reader.
  const role = (node, name) => { if (!node.hasAttribute('role')) node.setAttribute('role', name); };

  function labelCards(table) {
    const wrap = table.closest('.tableWrap');
    if (!wrap) return false;
    wrap.removeAttribute('data-cards'); // A wrapper can be reused for a table that cards cannot hold.
    if (table.matches(SKIP) || table.querySelector('.perf-heat')) return false;
    const head = table.tHead?.rows.length === 1 ? [...table.tHead.rows[0].cells] : [];
    if (!head.length || head.length > MAX_COLUMNS || head.some(cell => cell.colSpan > 1)) return false;
    const sections = [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])];
    // A cell that spans rows belongs to two cards at once, so such a table stays a table.
    if (sections.some(section => [...section.rows].some(row => [...row.cells].some(cell => cell.rowSpan > 1)))) return false;
    const sortable = head.some(cell => cell.querySelector('button'));
    // A header that sorts stays on screen as a row of buttons, without its arrow in the card labels.
    const labels = head.map(cell => (cell.querySelector('.sr-only') ? '' : text(cell).replace(/\s*[↑↓↕▲▼]$/, '')));
    wrap.setAttribute('data-cards', sortable ? 'sortable' : '');
    role(table, 'table');
    head.forEach(cell => { role(cell, 'columnheader'); if (!cell.querySelector('button')) cell.setAttribute('data-plain', ''); });
    role(table.tHead.rows[0], 'row');
    for (const section of sections) {
      for (const row of section.rows) {
        role(row, 'row');
        let column = 0; // A cell that spans moves every later cell along.
        for (const cell of row.cells) {
          const label = labels[column] || '';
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

  const pure = {MAX_COLUMNS, labelCards};
  if (!root) return pure;
  return {...pure, apply: () => root.document.querySelectorAll('.tableWrap table').forEach(labelCards)};
});
