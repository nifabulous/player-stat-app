(function exposeBasketballUiIndex(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./workload-card.js'),
      require('./competition-profile.js'),
      require('./rotation-predictions.js'),
    );
  } else if (root) {
    root.PSLBasketballUI = factory(
      root.PSLBasketballWorkload,
      root.PSLBasketballCompetitionProfile,
      root.PSLBasketballRotationPredictions,
    );
  }
})(typeof window === 'object' ? window : null, function (workloadLib, profileLib, rotationLib) {
  'use strict';

  const BASKETBALL_UI_SCRIPTS = Object.freeze([
    '/app/basketball/workload-card.js',
    '/app/basketball/competition-profile.js',
    '/app/basketball/rotation-predictions.js',
    '/app/basketball/index.js',
  ]);

  const basketballUiComponents = Object.freeze({
    renderWorkloadCard: workloadLib.renderWorkloadCard,
    renderCompetitionProfile: profileLib.renderCompetitionProfile,
    renderRotationAndPredictions: rotationLib.renderRotationAndPredictions,
  });

  function registerBasketballUi(registry = {}) {
    if (typeof registry.register === 'function') {
      registry.register('basketball', basketballUiComponents, BASKETBALL_UI_SCRIPTS);
    }
    return {
      sport: 'basketball',
      scripts: BASKETBALL_UI_SCRIPTS,
      components: basketballUiComponents,
    };
  }

  return {
    BASKETBALL_UI_SCRIPTS,
    basketballUiComponents,
    registerBasketballUi,
    renderWorkloadCard: workloadLib.renderWorkloadCard,
    renderCompetitionProfile: profileLib.renderCompetitionProfile,
    renderRotationAndPredictions: rotationLib.renderRotationAndPredictions,
  };
});
