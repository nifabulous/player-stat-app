-- Migration draft for football market quotes: when each quote row was written.
-- Staged for coordinated numbering by ChatGPT (platform owner). Football code writes this column only when it
-- exists, so the code can merge before this draft is numbered.
--
-- captured_at is the capture cycle's time; imported_at is the wall-clock time the row was written. The stacking
-- export needs the second to prove a quote was in the database by a forecast's cutoff. NULL means the row was
-- written before this column existed, so its import time is unknown.

ALTER TABLE football_market_quotes ADD COLUMN imported_at TEXT;
