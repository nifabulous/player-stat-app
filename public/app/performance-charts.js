'use strict';

/* Pure helpers for the Performance overview: wording, number formats, scales and SVG charts.
   Nothing here touches the DOM or computes a statistic. The server does that. */
(function exposePerformanceCharts(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PSLPerfCharts = api;
})(typeof window === 'object' ? window : null, function factory() {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MARKETS = {points: 'Points', rebounds: 'Rebounds', assists: 'Assists', threes: 'Threes', turnovers: 'Turnovers',
    blocks: 'Blocks', steals: 'Steals', pointsRebounds: 'Points and rebounds', pointsAssists: 'Points and assists',
    pra: 'Points, rebounds and assists', assistsRebounds: 'Assists and rebounds', stealsBlocks: 'Steals and blocks',
    personalFouls: 'Personal fouls', firstQuarterPoints: 'First quarter points'};
  const PRICES = {'not-standalone': 'Same game and unlabelled', sgm: 'Same game', unspecified: 'Unlabelled', standalone: 'Standalone'};
  const STATUSES = {collecting: 'Collecting results', 'not-proven': 'Has not beaten the bookmaker', proven: 'Passed',
    'prices-missing': 'Too many prices missing', 'check-price-type': 'Price type needs checking'};
  const HEAT_FLOOR = 30; // Fewer settled selections than this is too few to shade.

  const escape = value => String(value).replace(/[&<>"']/g, mark => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[mark]));
  const known = value => value !== null && value !== undefined && Number.isFinite(Number(value));
  const count = value => (known(value) ? Number(value).toLocaleString('en-GB') : 'n/a');
  const percent = (value, digits = 1) => (known(value) ? `${(Number(value) * 100).toFixed(digits)}%` : 'n/a');
  const number = (value, digits = 1) => (known(value) ? Number(value).toLocaleString('en-GB', {minimumFractionDigits: digits, maximumFractionDigits: digits}) : 'n/a');
  const marketName = key => MARKETS[key] || String(key);
  const priceName = key => PRICES[key] || String(key);
  const statusName = key => STATUSES[key] || String(key);
  const bookName = key => String(key).split('-').map((word, index) => (index ? word : word.charAt(0).toUpperCase() + word.slice(1))).join(' ');

  function shortDay(day) {
    const time = new Date(`${day}T00:00:00.000Z`);
    return Number.isFinite(time.getTime()) ? `${time.getUTCDate()} ${MONTHS[time.getUTCMonth()]}` : 'n/a';
  }

  // About four round steps that cover the range.
  function ticks(min, max, wanted = 4) {
    const span = max - min || 1;
    const rough = span / wanted;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(value => value >= rough);
    const first = Math.floor(min / step) * step;
    const out = [];
    for (let value = first; value < max + step - 1e-9; value += step) out.push(Math.round(value * 1e6) / 1e6);
    return out;
  }

  const scale = (from, to, low, high) => value => low + (to === from ? 0.5 : (value - from) / (to - from)) * (high - low);
  const svg = (width, height, label, body) => `<svg class="perf-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${escape(label)}">${body}</svg>`;
  const fix = value => Math.round(value * 10) / 10;

  function yAxis(values, y, left, right, format) {
    return values.map(value => `<line class="perf-grid${value === 0 ? ' is-zero' : ''}" x1="${left}" x2="${right}" y1="${fix(y(value))}" y2="${fix(y(value))}"/>`
      + `<text class="perf-tick" x="${left - 6}" y="${fix(y(value)) + 4}" text-anchor="end">${escape(format(value))}</text>`).join('');
  }

  // Day labels, skipping some when they would collide.
  function dayLabels(rows, x, baseline) {
    const room = rows.length > 1 ? x(1) - x(0) : 100;
    const every = Math.max(1, Math.ceil(46 / Math.max(1, room)));
    return rows.map((row, index) => ((rows.length - 1 - index) % every === 0
      ? `<text class="perf-tick" x="${fix(x(index))}" y="${baseline}" text-anchor="middle">${escape(shortDay(row.day))}</text>` : '')).join('');
  }

  const hit = (cx, cy, attributes, tip) => `<circle class="perf-hit" cx="${cx}" cy="${cy}" r="13" tabindex="0" role="button" ${attributes} data-tip="${escape(tip)}" aria-label="${escape(tip)}"/>`;
  const dayTip = row => `${shortDay(row.day)}: ${number(row.profit)} units that day, ${number(row.cumulative)} in total, ${count(row.units)} settled`;

  function profitChart(rows, width, selected) {
    const height = 220, left = 46, right = width - 14, top = 12, bottom = height - 28;
    const values = rows.map(row => row.cumulative);
    const steps = ticks(Math.min(0, ...values), Math.max(0, ...values));
    const x = scale(0, rows.length - 1, left + 16, right - 16);
    const y = scale(steps[0], steps.at(-1), bottom, top);
    const line = rows.map((row, index) => `${index ? 'L' : 'M'}${fix(x(index))} ${fix(y(row.cumulative))}`).join(' ');
    const marks = rows.map((row, index) => `<g><circle class="perf-dot is-model${row.day === selected ? ' is-picked' : ''}" cx="${fix(x(index))}" cy="${fix(y(row.cumulative))}" r="4.5"/>`
      + `${hit(fix(x(index)), fix(y(row.cumulative)), `data-perf-day="${escape(row.day)}"`, dayTip(row))}</g>`).join('');
    return svg(width, height, 'Running simulated profit in units by game day',
      `${yAxis(steps, y, left, right, value => count(value))}<path class="perf-line is-model" d="${line}"/>${marks}${dayLabels(rows, x, height - 8)}`);
  }

  function drawdownChart(rows, width, selected) {
    const height = 150, left = 46, right = width - 14, top = 12, bottom = height - 28;
    const steps = ticks(0, Math.max(1, ...rows.map(row => row.drawdown)), 3);
    const x = scale(0, rows.length - 1, left + 16, right - 16);
    const y = scale(0, steps.at(-1), top, bottom);
    const thick = Math.max(4, Math.min(24, (rows.length > 1 ? x(1) - x(0) : 40) - 2));
    const bars = rows.map((row, index) => {
      const size = Math.max(0, y(row.drawdown) - top);
      const round = Math.min(4, size, thick / 2);
      const from = fix(x(index) - thick / 2);
      const tip = `${shortDay(row.day)}: ${number(row.drawdown)} units below the best point`;
      return `<g><path class="perf-bar${row.day === selected ? ' is-picked' : ''}" d="M${from} ${top} h${fix(thick)} v${fix(size - round)} q0 ${fix(round)} ${fix(-round)} ${fix(round)} h${fix(-(thick - 2 * round))} q${fix(-round)} 0 ${fix(-round)} ${fix(-round)} z"/>`
        + `<rect class="perf-hit" x="${fix(x(index) - Math.max(thick, 24) / 2)}" y="${top}" width="${fix(Math.max(thick, 24))}" height="${bottom - top}" tabindex="0" role="button" data-perf-day="${escape(row.day)}" data-tip="${escape(tip)}" aria-label="${escape(tip)}"/></g>`;
    }).join('');
    return svg(width, height, 'Fall from the best running profit by game day',
      `${yAxis(steps, y, left, right, value => count(value))}${bars}${dayLabels(rows, x, height - 8)}`);
  }

  // Both axes share one scale, so the dashed diagonal marks a chance that came true exactly as often as stated.
  function calibrationChart(bands, width, selected) {
    const size = Math.min(width, 460);
    const left = 46, right = size - 14, top = 12, bottom = size - 40;
    const values = bands.flatMap(band => [band.predicted, band.observed, band.bookmaker, band.bookmakerObserved]).filter(known);
    const floor = Math.max(0, Math.floor((Math.min(1, ...values) - 0.001) * 10) / 10);
    const steps = ticks(floor, 1, 5).filter(value => value <= 1);
    const x = scale(floor, 1, left, right);
    const y = scale(floor, 1, bottom, top);
    const series = (kind, across, up, title, drill) => {
      const points = bands.filter(band => known(band[across]) && known(band[up]));
      const line = points.map((band, index) => `${index ? 'L' : 'M'}${fix(x(band[across]))} ${fix(y(band[up]))}`).join(' ');
      return `<path class="perf-line is-${kind}" d="${line}"/>` + points.map(band => {
        const cx = fix(x(band[across]));
        const cy = fix(y(band[up]));
        const picked = drill && selected !== undefined && Number(selected) === band.low;
        const tip = `${title}: said ${percent(band[across])}, happened ${percent(band[up])}, ${count(drill ? band.count : band.priced)} selections`;
        const target = drill ? `data-perf-band="${band.low}"` : '';
        return `<g><circle class="perf-dot is-${kind}${picked ? ' is-picked' : ''}" cx="${cx}" cy="${cy}" r="4.5"/>${hit(cx, cy, target, tip)}</g>`;
      }).join('');
    };
    const across = steps.map(value => `<text class="perf-tick" x="${fix(x(value))}" y="${bottom + 16}" text-anchor="middle">${percent(value, 0)}</text>`).join('');
    return svg(size, size, 'How often each stated chance came true, model and bookmaker',
      `${yAxis(steps, y, left, right, value => percent(value, 0))}${across}`
      + `<line class="perf-ideal" x1="${left}" y1="${bottom}" x2="${right}" y2="${top}"/>`
      + `<text class="perf-axis" x="${(left + right) / 2}" y="${size - 6}" text-anchor="middle">Stated chance</text>`
      + series('book', 'bookmaker', 'bookmakerObserved', 'Bookmaker', false)
      + series('model', 'predicted', 'observed', 'Model', true));
  }

  // Shade strength and direction for a return. Text stays in the ink colour, so the shade is kept light.
  function heat(roi, units) {
    if (!known(roi) || units < HEAT_FLOOR || Math.abs(roi) < 0.005) return {tone: 'flat', strength: 0};
    return {tone: roi > 0 ? 'up' : 'down', strength: Math.round(Math.min(1, Math.abs(roi) / 0.2) * 42 + 6)};
  }

  function biasReading(bias) {
    if (!known(bias)) return 'n/a';
    if (Math.abs(bias) < 0.05) return 'On target';
    return bias < 0 ? 'Expected more than happened' : 'Expected less than happened';
  }

  return {HEAT_FLOOR, escape, known, count, percent, number, marketName, priceName, statusName, bookName, shortDay, ticks,
    profitChart, drawdownChart, calibrationChart, heat, biasReading};
});
