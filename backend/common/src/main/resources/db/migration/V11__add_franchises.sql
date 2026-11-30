CREATE TABLE franchises (
    id uuid PRIMARY KEY,
    name varchar(255) NOT NULL,
    slug varchar(255) NOT NULL,
    description text,
    poster_object_key varchar(512),
    status varchar(20) NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT ux_franchises_slug UNIQUE (slug)
);

ALTER TABLE titles
    ADD COLUMN franchise_id uuid REFERENCES franchises (id),
    ADD COLUMN franchise_order integer,
    ADD CONSTRAINT ck_titles_franchise_membership CHECK (
        (franchise_id IS NULL AND franchise_order IS NULL)
        OR (franchise_id IS NOT NULL AND franchise_order IS NOT NULL AND franchise_order > 0)
    ),
    ADD CONSTRAINT ux_titles_franchise_order UNIQUE (franchise_id, franchise_order)
        DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE title_search_names
    ALTER COLUMN title_id DROP NOT NULL,
    ADD COLUMN franchise_id uuid REFERENCES franchises (id) ON DELETE CASCADE,
    ADD CONSTRAINT ux_title_search_names_franchise UNIQUE (franchise_id),
    DROP CONSTRAINT ck_title_search_names_source,
    ADD CONSTRAINT ck_title_search_names_source CHECK (
        (title_id IS NOT NULL AND franchise_id IS NULL AND (
            (source = 'DISPLAY_TITLE' AND alias_id IS NULL) OR (source = 'ALIAS' AND alias_id IS NOT NULL)
        ))
        OR (title_id IS NULL AND franchise_id IS NOT NULL AND source = 'FRANCHISE_NAME' AND alias_id IS NULL)
    );
