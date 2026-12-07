'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles', 'theme.css'), 'utf8');

// Body of the first rule whose selector starts at `selector`. Stops at the first closing brace, so
// it is only used for flat blocks. The media query is checked with its nested rule separately.
function blockBody(selector) {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing block: ${selector}`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  return css.slice(open + 1, close);
}

function hexTokens(body) {
  const tokens = {};
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})\s*;/g)) tokens[m[1]] = m[2];
  return tokens;
}

// WCAG 2.x relative luminance and contrast ratio.
function luminance(hex) {
  const channels = [1, 3, 5]
    .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const light = hexTokens(blockBody(':root{'));
const darkExplicit = hexTokens(blockBody(':root[data-theme="dark"]{'));
const darkMedia = hexTokens(blockBody('@media (prefers-color-scheme:dark)'));

const DARK_REQUIRED = ['page', 'surface', 'surface-2', 'row-sel', 'line', 'line-strong', 'text', 'text-2', 'hero', 'hero-text',
  'primary-text', 'tertiary-text', 'accent-text', 'heat-low', 'heat-low-text', 'heat-mid', 'heat-high', 'heat-high-text'];
const LIGHT_REQUIRED = [...DARK_REQUIRED, 'primary', 'secondary', 'tertiary', 'accent', 'oat', 'cactus', 'text-on-hue'];
const HUES = ['primary', 'secondary', 'tertiary', 'accent', 'oat', 'cactus'];

const TEXT_PAIRS = [
  ['text', 'page'], ['text', 'surface'], ['text', 'surface-2'], ['text', 'row-sel'],
  ['text-2', 'page'], ['text-2', 'surface'], ['text-2', 'surface-2'], ['text-2', 'row-sel'],
  ['hero-text', 'hero'],
  ['primary-text', 'page'], ['primary-text', 'surface'], ['primary-text', 'surface-2'], ['primary-text', 'row-sel'],
  ['tertiary-text', 'page'], ['tertiary-text', 'surface'], ['tertiary-text', 'surface-2'], ['tertiary-text', 'row-sel'],
  ['accent-text', 'page'], ['accent-text', 'surface'], ['accent-text', 'surface-2'], ['accent-text', 'row-sel'],
  ['text-on-hue', 'primary'], ['text-on-hue', 'secondary'], ['text-on-hue', 'tertiary'],
  ['text-on-hue', 'accent'], ['text-on-hue', 'oat'], ['text-on-hue', 'cactus'],
  ['heat-low-text', 'heat-low'], ['text-on-hue', 'heat-mid'], ['heat-high-text', 'heat-high'],
];

test('light tokens define every role in the spec', () => {
  for (const name of LIGHT_REQUIRED) assert.match(light[name] ?? '', /^#[0-9A-F]{6}$/i, `--${name} missing`);
});

test('dark tokens redefine every surface and text role, in both the OS query and the explicit switch', () => {
  for (const block of [darkExplicit, darkMedia]) {
    for (const name of DARK_REQUIRED) assert.ok(block[name], `--${name} missing in a dark block`);
  }
});

test('the OS dark query and the explicit dark switch define the same colours', () => {
  for (const name of DARK_REQUIRED) assert.equal(darkMedia[name], darkExplicit[name], `--${name}`);
});

test('hue roles are the same in light and dark', () => {
  for (const name of HUES) {
    for (const block of [darkExplicit, darkMedia]) {
      if (block[name]) assert.equal(block[name], light[name], `--${name}`);
    }
  }
});

test('heat ramp uses only shades of green, with green the dominant channel', () => {
  for (const block of [light, darkExplicit]) {
    for (const name of ['heat-low', 'heat-mid', 'heat-high']) {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(block[name].slice(i, i + 2), 16));
      assert.ok(g > r && g > b, `--${name} ${block[name]} is not a shade of green`);
    }
  }
});

test('text pairs meet WCAG AA (4.5:1) in light mode', () => {
  for (const [fg, bg] of TEXT_PAIRS) {
    assert.ok(contrast(light[fg], light[bg]) >= 4.5, `${fg} on ${bg} is ${contrast(light[fg], light[bg]).toFixed(2)}`);
  }
});

test('text pairs meet WCAG AA (4.5:1) in dark mode', () => {
  const tokens = {...light, ...darkExplicit};
  for (const [fg, bg] of TEXT_PAIRS) {
    assert.ok(contrast(tokens[fg], tokens[bg]) >= 4.5, `${fg} on ${bg} is ${contrast(tokens[fg], tokens[bg]).toFixed(2)}`);
  }
});
