'use strict';
// A competition's default Flashscore page is its current season, and it rolls over to the next one on its own. The
// season configured here goes stale when that happens, so the season is read from the page that was fetched.

// "2027" or "2026/27" from the page heading, or null when the page does not say.
function parseFlashscorePageSeason(html = '') {
  const label = String(html).match(/heading__info">\s*(\d{4}(?:\/\d{4})?)\s*</)?.[1];
  return label ? label.replace(/\/\d{2}(\d{2})$/, '/$1') : null;
}

// Whether a page showing `shown` is confirmed to be the season that was asked for. A page that does not say is not
// confirmation. A calendar-style "2026" also names the split season that starts that year, which is how J1 League is
// configured.
function pageShowsSeason(shown, wanted) {
  if (!shown) return false;
  const asked = String(wanted).trim().replace(/\/\d{2}(\d{2})$/, '/$1');
  return shown === asked || (/^\d{4}$/.test(asked) && shown.startsWith(`${asked}/`));
}

module.exports = {parseFlashscorePageSeason, pageShowsSeason};
