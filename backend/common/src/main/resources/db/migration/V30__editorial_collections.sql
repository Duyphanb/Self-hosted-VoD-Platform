CREATE TABLE editorial_collections (
    id uuid PRIMARY KEY,
    name varchar(100) COLLATE "C" NOT NULL CHECK (name <> '' AND name = btrim(name)),
    description varchar(500) NOT NULL,
    status varchar(20) NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    updated_by uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT
);
CREATE INDEX ix_editorial_collections_status_name ON editorial_collections (status, name, id);

CREATE TABLE editorial_members (
    collection_id uuid NOT NULL REFERENCES editorial_collections (id) ON DELETE RESTRICT,
    title_id uuid NOT NULL REFERENCES titles (id) ON DELETE RESTRICT,
    position smallint NOT NULL CHECK (position BETWEEN 1 AND 200),
    PRIMARY KEY (collection_id, title_id),
    UNIQUE (collection_id, position)
);
CREATE INDEX ix_editorial_members_title ON editorial_members (title_id, collection_id);

-- This row serializes the one-time default and both ordered Home lists.
CREATE TABLE editorial_home (
    singleton boolean PRIMARY KEY CHECK (singleton),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    default_consumed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES users (id) ON DELETE RESTRICT
);
INSERT INTO editorial_home (singleton) VALUES (true);

CREATE TABLE editorial_pins (
    collection_id uuid PRIMARY KEY REFERENCES editorial_collections (id) ON DELETE RESTRICT,
    position smallint NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 3)
);

CREATE TABLE editorial_hero (
    title_id uuid PRIMARY KEY REFERENCES titles (id) ON DELETE RESTRICT,
    position smallint NOT NULL UNIQUE CHECK (position BETWEEN 1 AND 5)
);
