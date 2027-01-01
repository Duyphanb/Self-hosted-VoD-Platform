-- Keep the per-slot clock after discard so delayed writes cannot recreate a removed draft.
CREATE TABLE studio_editor_drafts (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    slot varchar(128) NOT NULL CHECK (slot <> ''),
    version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
    saved_at timestamptz,
    payload jsonb,
    PRIMARY KEY (user_id, slot),
    CHECK ((payload IS NULL) = (saved_at IS NULL)),
    CHECK (payload IS NULL OR (version > 0 AND jsonb_typeof(payload) = 'object'))
);
