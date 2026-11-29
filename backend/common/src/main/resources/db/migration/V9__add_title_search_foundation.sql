ALTER TABLE titles DROP COLUMN search_vector;

CREATE TABLE title_aliases (
    id uuid PRIMARY KEY,
    title_id uuid NOT NULL REFERENCES titles (id) ON DELETE CASCADE,
    name varchar(255) NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
    locale varchar(35),
    kind varchar(20) NOT NULL DEFAULT 'OTHER'
        CHECK (kind IN ('ORIGINAL', 'LOCALIZED', 'ROMAJI', 'NATIVE', 'ENGLISH', 'SYNONYM', 'OTHER')),
    created_at timestamptz NOT NULL,
    CONSTRAINT ux_title_aliases_title_name UNIQUE (title_id, name)
);

CREATE TABLE title_search_names (
    id uuid PRIMARY KEY,
    title_id uuid NOT NULL REFERENCES titles (id) ON DELETE CASCADE,
    source varchar(20) NOT NULL,
    alias_id uuid REFERENCES title_aliases (id) ON DELETE CASCADE,
    name varchar(255) NOT NULL,
    exact_key text COLLATE "C" NOT NULL,
    folded_key text COLLATE "C" NOT NULL,
    compact_key text COLLATE "C" NOT NULL,
    index_version integer NOT NULL,
    CONSTRAINT ck_title_search_names_source CHECK (
        (source = 'DISPLAY_TITLE' AND alias_id IS NULL) OR (source = 'ALIAS' AND alias_id IS NOT NULL)
    )
);

CREATE INDEX ix_title_search_names_title_id ON title_search_names (title_id);
CREATE INDEX ix_title_search_names_alias_id ON title_search_names (alias_id);
CREATE INDEX ix_title_search_names_exact_key ON title_search_names (exact_key);
CREATE INDEX ix_title_search_names_folded_key ON title_search_names (folded_key);
CREATE INDEX ix_title_search_names_compact_key ON title_search_names (compact_key);

CREATE TABLE title_search_documents (
    title_id uuid PRIMARY KEY REFERENCES titles (id) ON DELETE CASCADE,
    document tsvector NOT NULL,
    index_version integer NOT NULL,
    rebuilt_at timestamptz NOT NULL
);

CREATE INDEX ix_title_search_documents_document ON title_search_documents USING GIN (document);
