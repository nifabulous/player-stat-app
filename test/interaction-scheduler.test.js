'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {frame, debounce} = require('../public/interaction-scheduler.js');

test('frame keeps the latest arguments and coalesces calls until the next frame', () => {
  const callbacks = [];
  const original = global.requestAnimationFrame;
  global.requestAnimationFrame = callback => { callbacks.push(callback); return callbacks.length; };
  try {
    const calls = [];
    const scheduled = frame(value => calls.push(value));
    scheduled('first');
    scheduled('latest');
    assert.equal(callbacks.length, 1);
    callbacks.shift()();
    assert.deepEqual(calls, ['latest']);
  } finally {
    global.requestAnimationFrame = original;
  }
});

test('debounce runs only the latest call after the quiet period', async () => {
  const calls = [];
  const scheduled = debounce(value => calls.push(value), 5);
  scheduled('first');
  scheduled('latest');
  assert.deepEqual(calls, []);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.deepEqual(calls, ['latest']);
});
