'use strict';

// SQL fragments shared by the football read paths that need point-in-time comparisons.

// Timestamps are compared to the millisecond; datetime() would truncate to whole seconds.
const MS = expression => `strftime('%Y-%m-%d %H:%M:%f', ${expression})`;

// Kickoff of a football_matches row aliased m, as a comparable UTC timestamp, used for filtering, ordering and MAX. A
// kickoff with an offset is converted to UTC. Rows written before kickoffs were normalized can hold a bare time such
// as "20:00"; those fall back to the end of the match date.
const KICKOFF_OR_END_OF_DAY = `CASE WHEN m.kickoff_time GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'
    THEN COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', m.kickoff_time), m.match_date || 'T23:59:59.000Z')
    ELSE m.match_date || 'T23:59:59.000Z' END`;

module.exports = {MS, KICKOFF_OR_END_OF_DAY};
