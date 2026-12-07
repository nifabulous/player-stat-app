'use strict';

// Small, dependency-free interaction primitives shared by the vanilla app.
// The CommonJS branch keeps the timing behaviour unit-testable in Node; the
// browser branch exposes the same API as window.PSLInteractions.
(function expose(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory(globalThis);
  else root.PSLInteractions = factory(root);
})(typeof globalThis === 'object' ? globalThis : this, function(root){
  const scheduleFrame = callback => {
    if (typeof root.requestAnimationFrame === 'function') return root.requestAnimationFrame(callback);
    return root.setTimeout(callback, 0);
  };
  const cancelFrame = handle => {
    if (typeof root.cancelAnimationFrame === 'function') root.cancelAnimationFrame(handle);
    else root.clearTimeout(handle);
  };

  function frame(callback){
    let queued = false;
    let handle = null;
    let latestArgs = [];
    const scheduled = (...args) => {
      latestArgs = args;
      if (queued) return;
      queued = true;
      handle = scheduleFrame(() => {
        queued = false;
        handle = null;
        const currentArgs = latestArgs;
        latestArgs = [];
        callback(...currentArgs);
      });
    };
    scheduled.cancel = () => {
      if (handle !== null) cancelFrame(handle);
      queued = false;
      handle = null;
      latestArgs = [];
    };
    return scheduled;
  }

  function debounce(callback, wait = 140){
    let timer = null;
    let latestArgs = [];
    const scheduled = (...args) => {
      latestArgs = args;
      if (timer !== null) root.clearTimeout(timer);
      timer = root.setTimeout(() => {
        timer = null;
        const currentArgs = latestArgs;
        latestArgs = [];
        callback(...currentArgs);
      }, wait);
    };
    scheduled.cancel = () => {
      if (timer !== null) root.clearTimeout(timer);
      timer = null;
      latestArgs = [];
    };
    return scheduled;
  }

  function reducedMotion(){
    try {
      return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  function transition(update, {name = 'app'} = {}){
    const doc = root.document;
    if (!doc || reducedMotion() || typeof doc.startViewTransition !== 'function') return update();
    try {
      if (name && doc.documentElement) doc.documentElement.dataset.viewTransition = name;
      const result = doc.startViewTransition(update);
      if (result && result.finished && typeof result.finished.finally === 'function') {
        result.finished.finally(() => {
          if (name && doc.documentElement) delete doc.documentElement.dataset.viewTransition;
        });
      }
      return result;
    } catch {
      if (name && doc.documentElement) delete doc.documentElement.dataset.viewTransition;
      return update();
    }
  }

  return {frame, debounce, transition};
});
