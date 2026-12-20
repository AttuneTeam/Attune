-- Tell Fathom's content apart from what the manager wrote.

-- Null means someone added it in Attune.
ALTER TABLE action_items ADD COLUMN source text CHECK (source IN ('fathom'));

-- Earlier imports copied Fathom's summary into the interaction's notes. False
-- marks those until the next import has moved it out again (lib/fathom/separate.ts).
-- The summary is encrypted, so this cannot be done here.
ALTER TABLE fathom_meetings ADD COLUMN notes_separated boolean NOT NULL DEFAULT false;

NOTIFY pgrst, 'reload schema';
