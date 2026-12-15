CREATE TABLE custom_lists (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name varchar(100) NOT NULL CONSTRAINT ck_custom_lists_name CHECK (name <> ''),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE UNIQUE INDEX ux_custom_lists_user_name ON custom_lists (user_id, lower(name));

CREATE TABLE custom_list_items (
    list_id uuid NOT NULL REFERENCES custom_lists(id) ON DELETE CASCADE,
    title_id uuid NOT NULL REFERENCES titles(id) ON DELETE RESTRICT,
    added_at timestamptz NOT NULL,
    PRIMARY KEY (list_id, title_id)
);
