-- Keep existing milestones. Pending jobs from before V26 cannot establish availability without approval.
CREATE OR REPLACE FUNCTION public.record_first_playable() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    parent_id uuid;
    single_id uuid;
    eligible uuid[];
    observed_at timestamptz;
    launch boolean;
    batch_id uuid;
BEGIN
    IF TG_TABLE_NAME = 'titles' THEN
        parent_id := NEW.id;
        PERFORM id FROM public.episodes
        WHERE title_id = parent_id AND status = 'PUBLISHED' AND first_playable_at IS NULL
        ORDER BY id FOR NO KEY UPDATE;
    ELSIF TG_TABLE_NAME = 'episodes' THEN
        parent_id := NEW.title_id;
        single_id := NEW.id;
    ELSE
        SELECT e.title_id, e.id INTO STRICT parent_id, single_id
        FROM public.video_assets a JOIN public.episodes e ON e.id = a.episode_id
        WHERE a.id = NEW.video_asset_id;
    END IF;

    -- A separate READ COMMITTED statement sees the preceding title lock holder's commit.
    SELECT array_agg(e.id) INTO eligible
    FROM public.episodes e
    JOIN public.titles t ON t.id = e.title_id
    JOIN public.released_episode_assets a ON a.episode_id = e.id
    WHERE t.id = parent_id AND (single_id IS NULL OR e.id = single_id)
      AND t.status = 'PUBLISHED' AND e.status = 'PUBLISHED' AND e.first_playable_at IS NULL;
    IF eligible IS NULL THEN
        RETURN NULL;
    END IF;

    observed_at := clock_timestamp();
    UPDATE public.titles SET first_playable_at = observed_at, first_playable_source = 'LIVE'
    WHERE id = parent_id AND first_playable_at IS NULL;
    launch := FOUND;
    IF NOT launch THEN
        batch_id := gen_random_uuid();
    END IF;
    UPDATE public.episodes
    SET first_playable_at = observed_at, first_playable_kind = CASE WHEN launch THEN 'LAUNCH' ELSE 'UPDATE' END,
        first_playable_group_id = batch_id
    WHERE id = ANY(eligible) AND first_playable_at IS NULL;
    RETURN NULL;
END
$$;
