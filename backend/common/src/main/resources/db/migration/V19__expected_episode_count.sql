ALTER TABLE titles
    ADD COLUMN expected_episode_count integer,
    ADD CONSTRAINT ck_titles_expected_episode_count CHECK (
        expected_episode_count IS NULL OR (content_type <> 'MOVIE' AND expected_episode_count > 0)
    );
