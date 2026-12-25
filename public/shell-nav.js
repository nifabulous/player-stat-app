'use strict';

/* Navigation model for the app shell. Pure data and functions, no DOM.
   It maps the existing view state (view, predictionSection, insightsSection) onto nine destinations,
   so the URL schema in view-state.js stays the only routing implementation. Spec section 4. */
(function exposeShellNav(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLShellNav = api;
})(typeof window === 'object' ? window : null, function factory() {
  const GROUPS = Object.freeze([
    {id: 'workspace', label: 'Workspace'},
    {id: 'intelligence', label: 'Intelligence'},
    {id: 'administration', label: 'Administration'},
  ]);

  // `needs` lists capability flags. A section is available only when every flag is true.
  const section = (id, label, target, needs = []) => Object.freeze({id, label, target: Object.freeze(target), needs: Object.freeze(needs)});
  const destination = (id, group, label, summary, sections) => Object.freeze({id, group, label, summary, sections: Object.freeze(sections)});

  const DESTINATIONS = Object.freeze([
    destination('today', 'workspace', 'Today', 'The daily research slate for the chosen day.', [
      section('overview', 'Overview', {view: 'today'}, ['basketball']),
      section('slate', 'Slate', {view: 'predictions', predictionSection: 'today'}, ['basketball']),
    ]),
    destination('watchlist', 'workspace', 'Watchlist', 'Players you follow and what changed for them.', [
      section('watchlist', 'Watchlist', {view: 'watchlist'}, ['nba']),
    ]),
    destination('matches', 'workspace', 'Matches', 'Fixtures, results and match analysis.', [
      section('match-center', 'Match Center', {view: 'match'}, ['matchAvailable']),
    ]),
    destination('players', 'workspace', 'Players', 'Season statistics, leaders and comparisons.', [
      section('players', 'Players', {view: 'players'}),
      section('leaders', 'Leaders', {view: 'leaders'}),
      section('compare', 'Compare', {view: 'compare'}),
      section('history', 'Historical comparison', {view: 'history'}),
    ]),
    destination('teams', 'workspace', 'Teams', 'Team statistics, form and matchups.', [
      section('teams', 'Teams', {view: 'teams'}),
    ]),
    destination('predictions', 'intelligence', 'Predictions', 'Forecasts, agent decisions and streaks.', [
      section('forecasts', 'Forecasts', {view: 'predictions', predictionSection: 'forecasts'}, ['basketball']),
      section('football-forecasts', 'Forecasts', {view: 'predictions'}, ['football']),
      section('agent-decisions', 'Agent Decisions', {view: 'insights', insightsSection: 'predictions'}, ['basketball']),
      section('streaks', 'Streaks', {view: 'predictions', predictionSection: 'streaks'}, ['basketball']),
    ]),
    destination('specialists', 'intelligence', 'Specialists', 'Market specialists and their projections.', [
      section('three-pm', '3PM', {view: 'insights', insightsSection: 'three-pm'}, ['nba']),
      section('points', 'Points', {view: 'insights', insightsSection: 'points'}, ['nba']),
      section('rebounds', 'Rebounds', {view: 'insights', insightsSection: 'rebounds'}, ['nba']),
      section('assists', 'Assists', {view: 'insights', insightsSection: 'assists'}, ['nba']),
      section('steals', 'Steals', {view: 'insights', insightsSection: 'steals'}, ['nba']),
      section('blocks', 'Blocks', {view: 'insights', insightsSection: 'blocks'}, ['nba']),
      section('turnovers', 'Turnovers', {view: 'insights', insightsSection: 'turnovers'}, ['nba']),
      section('pf', 'Personal Fouls', {view: 'insights', insightsSection: 'pf'}, ['nba', 'pfRegistered']),
    ]),
    destination('performance', 'intelligence', 'Performance', 'How forecasts and agents have performed.', [
      section('overview', 'Overview', {view: 'performance'}, ['nba']),
      section('accuracy', 'Accuracy', {view: 'predictions', predictionSection: 'accuracy'}, ['basketball']),
      section('effectiveness', 'Agent effectiveness', {view: 'insights', insightsSection: 'performance'}, ['basketball']),
      section('post-game', 'Post-game', {view: 'insights', insightsSection: 'postgame'}, ['basketball']),
    ]),
    destination('research', 'intelligence', 'Research', 'Analyst, research findings and strategy.', [
      section('findings', 'Research findings', {view: 'insights', insightsSection: 'research'}, ['basketball']),
      section('strategy', 'Strategy', {view: 'insights', insightsSection: 'strategy'}, ['basketball']),
      section('analyst', 'Analyst', {view: 'insights', insightsSection: 'analyst'}, ['basketball']),
    ]),
    destination('system', 'administration', 'System', 'Data health, agent activity and model health.', [
      section('data-health', 'Data health', {view: 'health'}),
      section('agent-activity', 'Agent activity', {view: 'insights', insightsSection: 'activity'}, ['basketball']),
      section('agent-overview', 'Agent overview', {view: 'insights', insightsSection: 'overview'}, ['basketball']),
      section('model-health', 'Model health', {view: 'predictions', predictionSection: 'health'}, ['basketball']),
    ]),
  ]);

  const SPORT_FLAGS = ['basketball', 'football'];
  // On phones the bar holds four destinations plus More, filled in this order from what is available.
  const PHONE_ORDER = Object.freeze(['today', 'matches', 'players', 'predictions', 'teams']);

  function capabilities({sport, competition = null, matchAvailable = false, pfRegistered = false} = {}) {
    const basketball = sport === 'basketball';
    // A null competition is the live default, which is the NBA. The specialist models are NBA specific.
    const nba = basketball && (competition === null || competition === undefined || competition === '' || competition === 'basketball:nba');
    return {basketball, football: sport === 'football', nba, matchAvailable: Boolean(matchAvailable), pfRegistered: Boolean(pfRegistered)};
  }

  const isAvailable = (item, caps) => item.needs.every(flag => caps[flag] === true);

  function navModel(caps) {
    return GROUPS.map(group => ({
      id: group.id,
      label: group.label,
      destinations: DESTINATIONS
        .filter(item => item.group === group.id)
        .map(item => ({id: item.id, label: item.label, summary: item.summary, sections: item.sections.filter(entry => isAvailable(entry, caps)).map(entry => ({id: entry.id, label: entry.label}))}))
        .filter(item => item.sections.length > 0),
    })).filter(group => group.destinations.length > 0);
  }

  // Finds where a view state lives, whether or not it is currently available.
  function locate({view, predictionSection, insightsSection, sport} = {}) {
    const effectiveView = view === 'player' ? 'players' : view;
    for (const item of DESTINATIONS) {
      for (const entry of item.sections) {
        const target = entry.target;
        if (target.view !== effectiveView) continue;
        if (target.predictionSection !== undefined && target.predictionSection !== predictionSection) continue;
        if (target.insightsSection !== undefined && target.insightsSection !== insightsSection) continue;
        if (SPORT_FLAGS.some(flag => entry.needs.includes(flag) && flag !== sport)) continue;
        return {item, entry};
      }
    }
    return null;
  }

  function resolve(state, caps) {
    const found = locate(state);
    if (!found) return {destination: null, section: null, available: false};
    return {destination: found.item.id, section: found.entry.id, available: isAvailable(found.entry, caps)};
  }

  function targetFor(destinationId, sectionId, caps) {
    const item = DESTINATIONS.find(entry => entry.id === destinationId);
    if (!item) return null;
    const open = item.sections.filter(entry => isAvailable(entry, caps));
    const chosen = open.find(entry => entry.id === sectionId) || open[0];
    return chosen ? {destination: item.id, section: chosen.id, ...chosen.target} : null;
  }

  function phoneBar(model) {
    const all = model.flatMap(group => group.destinations.map(item => item.id));
    const bar = PHONE_ORDER.filter(id => all.includes(id)).slice(0, 4);
    const more = all.filter(id => !bar.includes(id));
    more.sort((a, b) => (a === 'specialists' ? -1 : 0) - (b === 'specialists' ? -1 : 0));
    return {bar, more};
  }

  return {GROUPS, DESTINATIONS, capabilities, navModel, locate, resolve, targetFor, phoneBar};
});
