'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {animateView, animateControl, animateRing, animateCharts, motionAvailable} = require('../public/motion-adapter.js');

test('motion adapter uses Motion when available and targets opacity and transform only', () => {
  const calls = [];
  const original = global.Motion;
  global.Motion = {animate: (target, keyframes, options) => {
    calls.push({target, keyframes, options});
    return {cancel(){}};
  }};
  try {
    assert.equal(motionAvailable(), true);
    const target = {id: 'view-players'};
    const result = animateView(target);
    assert.ok(result);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(calls[0].keyframes).sort(), ['opacity', 'y']);
    assert.equal(calls[0].options.duration, 0.42);
  } finally {
    global.Motion = original;
  }
});

test('motion adapter safely falls back when the runtime is unavailable', () => {
  const original = global.Motion;
  delete global.Motion;
  try {
    assert.equal(motionAvailable(), false);
    assert.equal(animateView({id: 'view-players'}), null);
  } finally {
    global.Motion = original;
  }
});

test('motion adapter gives controls a short pressed-state scale', () => {
  const calls = [];
  const original = global.Motion;
  global.Motion = {animate: (target, keyframes, options) => {
    calls.push({target, keyframes, options});
    return {cancel(){}};
  }};
  try {
    const target = {id: 'themeToggle'};
    assert.ok(animateControl(target));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].keyframes.scale, [1, 0.96, 1]);
    assert.equal(calls[0].options.duration, 0.28);
  } finally {
    global.Motion = original;
  }
});

test('motion adapter interrupts a previous control animation on repeated input', () => {
  let stopped = 0;
  const original = global.Motion;
  global.Motion = {animate: () => ({stop(){ stopped++; }})};
  try {
    const target = {id: 'filter'};
    animateControl(target);
    animateControl(target);
    assert.equal(stopped, 1);
  } finally {
    global.Motion = original;
  }
});

test('motion adapter animates each chart once and ignores already animated charts', () => {
  const calls = [];
  const original = global.Motion;
  global.Motion = {animate: (target, keyframes, options) => {
    calls.push({target, keyframes, options});
    return {cancel(){}};
  }};
  try {
    const first = {dataset: {}};
    const second = {dataset: {motionAnimated: 'true'}};
    const scope = {querySelectorAll: selector => {
      assert.match(selector, /svg\.chart/);
      return [first, second];
    }};
    const results = animateCharts(scope);
    assert.equal(results.length, 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].keyframes, {opacity: [0, 1], y: [14, 0]});
    assert.equal(calls[0].options.duration, 1.2);
    assert.equal(first.dataset.motionAnimated, 'true');
  } finally {
    global.Motion = original;
  }
});

test('motion adapter uses a short update pass without replaying chart drawing', () => {
  const calls = [];
  const original = global.Motion;
  global.Motion = {animate: (target, keyframes, options) => {
    calls.push({target, keyframes, options});
    return {cancel(){}};
  }};
  try {
    const target = {
      dataset: {},
      classList: {
        added: [],
        contains: () => false,
        add(name){ this.added.push(name); },
      },
    };
    const scope = {
      dataset: {motionChartsReady: 'true'},
      querySelectorAll: () => [target],
    };
    const results = animateCharts(scope);
    assert.equal(results.length, 1);
    assert.deepEqual(calls[0].keyframes, {opacity: [0.72, 1], y: [4, 0]});
    assert.equal(calls[0].options.duration, 0.72);
    assert.deepEqual(target.classList.added, ['motion-update']);
  } finally {
    global.Motion = original;
  }
});

test('motion adapter draws the field-goal ring from empty to its measured value', () => {
  const calls = [];
  const original = global.Motion;
  global.Motion = {animate: (target, keyframes, options) => {
    calls.push({target, keyframes, options});
    return {cancel(){}};
  }};
  try {
    const progress = {dataset: {}, style: {}};
    const ring = {classList: {contains: name => name === 'ring'}, querySelector: selector => {
      assert.equal(selector, '.ring-progress');
      return progress;
    }};
    assert.equal(animateRing(ring), true);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].keyframes, {strokeDashoffset: [2 * Math.PI * 40, 0]});
    assert.equal(calls[1].options.duration, 1.05);
    assert.equal(progress.dataset.motionAnimated, 'true');
  } finally {
    global.Motion = original;
  }
});
