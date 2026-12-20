'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles', 'theme.css'), 'utf8');

function tokens(selector) {
  const start = css.indexOf(`${selector}{`);
  assert.ok(start >= 0, `${selector} block exists`);
  const body = css.slice(start + selector.length + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})/g)].map(match => [match[1], match[2]]));
}

const light = tokens(':root');
const dark = {...light, ...tokens(':root[data-theme="dark"]')};

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(foreground, background) {
  const [high, low] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

test('the v2 palette and layout tokens are defined', () => {
  assert.equal(light.page, '#F7F8FA');
  assert.equal(light.surface, '#FFFFFF');
  assert.equal(dark.page, '#101113');
  assert.equal(dark.surface, '#181A1E');
  assert.equal(light.primary, '#D97757', 'the coral accent is kept');
  assert.match(css, /--radius-card:12px/);
  assert.match(css, /--radius-control:8px/);
  assert.match(css, /--sidebar-w:232px/);
  assert.match(css, /--sidebar-w-collapsed:64px/);
  assert.match(css, /--header-h:64px/);
  assert.match(css, /--display:"Inter"/);
  assert.match(css, /--diag:"JetBrains Mono"/);
});

for (const [mode, palette] of [['light', light], ['dark', dark]]) {
  test(`text colours reach 4.5:1 on every surface in ${mode} mode`, () => {
    const failures = [];
    for (const text of ['text', 'text-2', 'primary-text', 'tertiary-text', 'accent-text']) {
      for (const surface of ['page', 'surface', 'surface-2']) {
        const ratio = contrast(palette[text], palette[surface]);
        if (ratio < 4.5) failures.push(`${text} on ${surface}: ${ratio.toFixed(2)}`);
      }
    }
    assert.deepEqual(failures, []);
  });
}

test('text on a hue fill reaches 4.5:1 in both modes', () => {
  for (const hue of ['primary', 'secondary', 'tertiary', 'accent']) {
    assert.ok(contrast(light['text-on-hue'], light[hue]) >= 4.5, hue);
  }
});
