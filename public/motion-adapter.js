'use strict';

// Motion is an optional enhancement. The app remains fully functional if the
// bundle is blocked, not yet loaded, or the user asks for reduced motion.
(function expose(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory(globalThis);
  else root.PSLMotion = factory(root);
})(typeof globalThis === 'object' ? globalThis : this, function(root){
  const controlAnimations = new WeakMap();

  function reducedMotion(){
    try {
      return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  function motionAvailable(){
    return Boolean(root.Motion && typeof root.Motion.animate === 'function');
  }

  function addClass(target, name){
    const list = target?.classList;
    if (!list || typeof list.add !== 'function') return;
    if (typeof list.contains === 'function' && list.contains(name)) return;
    list.add(name);
  }

  function animateView(target, {delay = 0.04, duration = 0.42} = {}){
    if (!target || reducedMotion() || !motionAvailable()) return null;
    return root.Motion.animate(target, {
      opacity: [0, 1],
      y: [14, 0],
    }, {
      duration,
      delay,
      ease: [0.16, 1, 0.3, 1],
    });
  }

  function animateControl(target, {duration = 0.28} = {}){
    if (!target || reducedMotion() || !motionAvailable()) return null;
    const previous = controlAnimations.get(target);
    if (previous) {
      if (typeof previous.stop === 'function') previous.stop();
      else if (typeof previous.cancel === 'function') previous.cancel();
    }
    const animation = root.Motion.animate(target, {
      scale: [1, 0.96, 1],
    }, {
      duration,
      ease: [0.16, 1, 0.3, 1],
    });
    if ((typeof target === 'object' && target !== null) || typeof target === 'function') {
      controlAnimations.set(target, animation);
    }
    return animation;
  }

  function animateRing(target, {delay = 0.08, duration = 0.42, ringDuration = 1.05, phase = 'initial', updateDuration = 0.24} = {}){
    if (!target) return false;
    if (phase === 'update') addClass(target, 'motion-update');
    if (reducedMotion() || !motionAvailable()) return false;
    if (target.dataset && target.dataset.motionAnimated === 'true') return false;
    if (target.dataset) target.dataset.motionAnimated = 'true';
    const progress = typeof target.querySelector === 'function' ? target.querySelector('.ring-progress') : null;
    if (phase === 'update') {
      if (progress) {
        if (progress.dataset) progress.dataset.motionAnimated = 'true';
        if (progress.style) progress.style.strokeDashoffset = '0';
      }
      return Boolean(root.Motion.animate(target, {
        opacity: [0.72, 1],
        y: [4, 0],
      }, {
        duration: updateDuration,
        ease: [0.16, 1, 0.3, 1],
      }));
    }
    const entrance = root.Motion.animate(target, {
      opacity: [0, 1],
      scale: [0.94, 1],
    }, {
      duration,
      delay,
      ease: [0.16, 1, 0.3, 1],
    });
    if (!progress) return Boolean(entrance);
    const circumference = 2 * Math.PI * 40;
    if (progress.dataset) progress.dataset.motionAnimated = 'true';
    if (progress.style) progress.style.strokeDashoffset = String(circumference);
    root.Motion.animate(progress, {
      strokeDashoffset: [circumference, 0],
    }, {
      duration: ringDuration,
      delay: delay + 0.08,
      ease: [0.16, 1, 0.3, 1],
    });
    return true;
  }

  function animateChart(target, {delay = 0, duration = 1.2, phase = 'initial', updateDuration = 0.72} = {}){
    if (!target) return null;
    if (target.dataset && target.dataset.motionAnimated === 'true') return null;
    if (target.classList && target.classList.contains('ring')) {
      return animateRing(target, {delay, duration, phase, updateDuration});
    }
    if (phase === 'update') addClass(target, 'motion-update');
    if (reducedMotion() || !motionAvailable()) return null;
    if (target.dataset) target.dataset.motionAnimated = 'true';
    const animation = root.Motion.animate(target, {
      opacity: phase === 'update' ? [0.72, 1] : [0, 1],
      y: phase === 'update' ? [4, 0] : [14, 0],
    }, {
      duration: phase === 'update' ? updateDuration : duration,
      delay: phase === 'update' ? 0 : delay,
      ease: [0.16, 1, 0.3, 1],
    });
    if (typeof target.querySelectorAll === 'function') {
      target.querySelectorAll('.line').forEach((line, index) => {
        if (line.style) {
          line.style.strokeDasharray = '1';
          line.style.strokeDashoffset = '1';
        }
        root.Motion.animate(line, {strokeDashoffset: [1, 0]}, {
          duration: phase === 'update'
            ? Math.max(0.58, updateDuration + index * 0.08)
            : Math.max(0.9, duration - 0.1 + index * 0.08),
          delay: phase === 'update' ? index * 0.06 : delay + index * 0.08,
          ease: [0.16, 1, 0.3, 1],
        });
      });
    }
    return animation;
  }

  function animateCharts(scope, {phase} = {}){
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];
    const update = phase ? phase === 'update' : scope.dataset?.motionChartsReady === 'true';
    if (scope.dataset) scope.dataset.motionChartsReady = 'true';
    return [...scope.querySelectorAll('svg.chart, svg.radar, svg.prediction-history-chart, svg.ring')]
      .map((target, index) => animateChart(target, {
        phase: update ? 'update' : 'initial',
        delay: update ? Math.min(index * 0.08, 0.24) : Math.min(index * 0.16, 0.48),
      }))
      .filter(Boolean);
  }

  return {animateView, animateControl, animateRing, animateChart, animateCharts, motionAvailable};
});
