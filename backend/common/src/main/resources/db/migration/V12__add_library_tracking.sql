CREATE TABLE library_entries (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title_id uuid NOT NULL REFERENCES titles(id) ON DELETE RESTRICT,
    status varchar(16) NOT NULL CHECK (status IN ('PLANNING', 'WATCHING', 'COMPLETED', 'PAUSED', 'DROPPED', 'REWATCHING')),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, title_id)
);

CREATE TABLE continue_watching_hidden (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title_id uuid NOT NULL REFERENCES titles(id) ON DELETE RESTRICT,
    hidden_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, title_id)
);

CREATE TABLE progress_generations (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    generation bigint NOT NULL CHECK (generation >= 0),
    updated_at timestamptz NOT NULL
);

INSERT INTO library_entries (user_id, title_id, status, created_at, updated_at)
SELECT user_id, title_id, 'PLANNING', created_at, created_at
FROM watchlist_items;

DO $$
BEGIN
    IF EXISTS (
        (SELECT user_id, title_id, created_at FROM watchlist_items
         EXCEPT
         SELECT user_id, title_id, created_at FROM library_entries)
        UNION ALL
        (SELECT user_id, title_id, created_at FROM library_entries
         EXCEPT
         SELECT user_id, title_id, created_at FROM watchlist_items)
    ) OR EXISTS (
        SELECT 1 FROM library_entries WHERE status <> 'PLANNING' OR updated_at <> created_at
    ) THEN
        RAISE EXCEPTION 'Library entries do not match the watchlist migration source';
    END IF;
END;
$$;

DROP TABLE watchlist_items;
DROP INDEX ix_watch_history_user_last_watched;
CREATE INDEX ix_watch_history_user_recent ON watch_history (user_id, last_watched_at DESC, episode_id DESC);
