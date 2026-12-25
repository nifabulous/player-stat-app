(function exposeModuleLoader(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory(null);
  else if (root) root.PSLModuleLoader = factory(root);
})(typeof window === 'object' ? window : null, function(root){
  'use strict';

  // Keep this list explicit: view state is user-controlled, but it must never
  // become an arbitrary script URL.
  const MODULES = Object.freeze({
    history: Object.freeze(['/app/history.js']),
    prediction: Object.freeze(['/app/history.js', '/app/prediction-core.js', '/app/performance-charts.js', '/app/prediction-ledger.js', '/app/prediction-panels.js', '/app/football-predictions.js', '/app/edges-panel.js']),
    profile: Object.freeze(['/app/prediction-core.js', '/app/history.js', '/app/profile.js']),
    match: Object.freeze(['/app/prediction-core.js', '/app/history.js', '/app/profile.js', '/app/basketball-lineup.js', '/app/match.js']),
    today: Object.freeze(['/app/specialist-model.js', '/app/watchlist-view.js', '/app/today-model.js', '/app/today.js']),
    watchlist: Object.freeze(['/app/specialist-model.js', '/app/watchlist-view.js']),
    performance: Object.freeze(['/app/performance-charts.js', '/app/performance.js']),
    drawer: Object.freeze(['/app/specialist-model.js', '/app/watchlist-view.js', '/app/player-drawer-model.js', '/app/player-drawer.js']),
    insights: Object.freeze(['/app/ai-insights.js', '/app/ai-postgame.js', '/app/ai-strategy.js', '/app/ai-three-pm.js', '/app/ai-stat-specialists.js', '/app/specialist-model.js', '/app/specialist-table.js', '/app/specialist-workspace.js', '/app/ai-analyst.js']),
    // On-demand basketball expansion components (served via APP_MODULES; loaded via loadAppModule('basketball')).
    basketball: Object.freeze(['/app/basketball/workload-card.js', '/app/basketball/competition-profile.js', '/app/basketball/rotation-predictions.js', '/app/basketball/index.js']),
  });
  const VIEW_MODULE = Object.freeze({
    history: 'history',
    health: 'history',
    predictions: 'prediction',
    player: 'profile',
    match: 'match',
    insights: 'insights',
    today: 'today',
    watchlist: 'watchlist',
    performance: 'performance',
    basketball: 'basketball',
  });
  const modulePromises = new Map();
  const scriptPromises = new Map();

  function versionedSource(src){
    const version = root?.document?.querySelector('meta[name="asset-version"]')?.content;
    return version ? `${src}?v=${encodeURIComponent(version)}` : src;
  }

  function loadScript(src){
    if (scriptPromises.has(src)) return scriptPromises.get(src);
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = versionedSource(src);
      script.async = false;
      script.dataset.appModule = 'true';
      script.onload = () => resolve(src);
      script.onerror = () => reject(new Error(`Could not load browser module ${src}`));
      document.head.appendChild(script);
    });
    scriptPromises.set(src, promise);
    return promise;
  }

  function loadAppModule(name){
    if (!Object.prototype.hasOwnProperty.call(MODULES, name)) {
      return Promise.reject(new Error(`Unknown browser module: ${name}`));
    }
    if (!modulePromises.has(name)) {
      modulePromises.set(
        name,
        MODULES[name]
          .reduce((chain, src) => chain.then(() => loadScript(src)), Promise.resolve())
          .then(() => {
            if (name === 'basketball' && root && root.PSLBasketballUI && typeof root.PSLBasketballUI.registerBasketballUi === 'function') {
              root.PSLBasketballUI.registerBasketballUi(root.PSLSportUiRegistry || {});
            }
            return name;
          }),
      );
    }
    return modulePromises.get(name);
  }

  function loadForView(view){
    const name = VIEW_MODULE[view];
    return name ? loadAppModule(name) : Promise.resolve(null);
  }

  const api = {MODULES, VIEW_MODULE, loadAppModule, loadForView};
  if (root) return api;
  return {MODULES, VIEW_MODULE};
});
