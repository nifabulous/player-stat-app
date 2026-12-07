-- Presentation name for a canonical player, kept apart from display_name.
-- display_name is the identity name new provider rows are matched against; renaming it can
-- attach a different player's aliases to the record. preferred_name is only ever shown.
ALTER TABLE canonical_players ADD COLUMN preferred_name TEXT;
