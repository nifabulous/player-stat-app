'use strict';

/* Semantics that every view needs and that many templates share: header scope on tables, keyboard access to tables that
   scroll, and heading levels without gaps. Applied to whatever is on the page after each render, so a new view gets
   them too. Plan: docs/superpowers/plans/2026-12-24-ui-08-audit.md */
(function exposeA11y(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLA11y = api;
})(typeof window === 'object' ? window : null, function factory(root) {
  const SCROLLERS = '.tableWrap,.prediction-table-surface,.drawer-table,.spec-table-wrap,.highlights';
  const HEADINGS = 'h1,h2,h3,h4,h5,h6';
  // Sort and filter buttons that are redrawn by their own click. Views that redraw more handle focus themselves.
  const REDRAWN = ['data-k', 'data-tk', 'data-grp', 'data-tgrp', 'data-pos', 'data-lstat', 'data-lbasis', 'data-pred-sort'];

  function focusKey(element, escape) {
    const name = REDRAWN.find(attribute => element.hasAttribute(attribute));
    return name ? `[${name}="${escape(element.getAttribute(name))}"]` : null;
  }

  function scopeHeaders(cells) {
    for (const cell of cells) if (!cell.hasAttribute('scope')) cell.setAttribute('scope', cell.closest('thead') ? 'col' : 'row');
  }

  // A region that scrolls must be reachable from the keyboard. The attributes are removed again when it no longer scrolls.
  // A name the page already gave a region is kept; data-a11y-scroll lists what was added here.
  function scrollRegions(regions) {
    for (const region of regions) {
      const scrolls = region.scrollWidth > region.clientWidth + 1 || region.scrollHeight > region.clientHeight + 1;
      if (!scrolls) {
        if (!region.hasAttribute('data-a11y-scroll')) continue;
        for (const name of region.getAttribute('data-a11y-scroll').split(' ')) region.removeAttribute(name);
        region.removeAttribute('data-a11y-scroll');
      } else if (!region.hasAttribute('tabindex')) {
        const added = ['tabindex'];
        region.setAttribute('tabindex', '0');
        if (!region.hasAttribute('aria-label')) {
          const heading = region.closest('section,.card,.drawer-block')?.querySelector(HEADINGS)?.textContent.trim().replace(/\s+/g, ' ');
          region.setAttribute('role', 'region');
          region.setAttribute('aria-label', `${heading || 'Data'} ${region.querySelector('table') ? 'table' : 'list'}`);
          added.push('role', 'aria-label');
        }
        region.setAttribute('data-a11y-scroll', added.join(' '));
      }
    }
  }

  // Given headings in page order, each may go at most one level below the one before it.
  function levelHeadings(headings) {
    let last = 0;
    for (const heading of headings) {
      const tag = Number(heading.tagName[1]);
      const level = last ? Math.min(tag, last + 1) : tag;
      if (level !== tag) heading.setAttribute('aria-level', String(level));
      else heading.removeAttribute('aria-level');
      last = level;
    }
  }

  const pure = {scopeHeaders, scrollRegions, levelHeadings, focusKey};
  if (!root) return pure;

  const doc = root.document;
  const shown = element => element.getClientRects().length > 0;
  let timer = null;
  let held = null; // The control whose click may redraw it, while it has focus.
  // Read in the capture phase, before the click redraws anything.
  doc.addEventListener('click', event => {
    const element = doc.activeElement;
    const selector = element && element !== doc.body && element.contains(event.target) ? focusKey(element, value => root.CSS.escape(value)) : null;
    held = selector ? {element, selector} : null;
  }, true);
  // Only when the control was removed from the page and nothing else took focus, so a deliberate move is left alone.
  function returnFocus() {
    if (!held || held.element.isConnected) return;
    if (doc.activeElement === doc.body) [...doc.querySelectorAll(held.selector)].find(shown)?.focus({preventScroll: true});
    held = null;
  }
  function apply() {
    timer = null;
    returnFocus();
    scopeHeaders(doc.querySelectorAll('th:not([scope])'));
    for (const area of doc.querySelectorAll('main,.drawer')) levelHeadings([...area.querySelectorAll(HEADINGS)].filter(shown));
    scrollRegions([...doc.querySelectorAll(SCROLLERS)].filter(shown));
  }
  // A timer, not an animation frame: a hidden tab does not paint but still renders.
  function schedule() { if (timer === null) timer = root.setTimeout(apply, 120); }

  // Cards are laid out at once, before the next paint, so a redrawn table never flashes at its desktop width.
  new root.MutationObserver(records => { root.PSLPhoneTables?.apply(records); schedule(); }).observe(doc.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open']});
  root.addEventListener('resize', schedule);
  root.PSLPhoneTables?.apply(); // Tables already on the page. Later ones arrive through the change records.
  schedule();
  return {...pure, apply};
});
