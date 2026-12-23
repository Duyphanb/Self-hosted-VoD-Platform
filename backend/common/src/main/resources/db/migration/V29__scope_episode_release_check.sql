-- A V25 season can contain a public, unplayable episode. Reordering does not release it.
-- A parent publication still checks every public child, including pre-upgrade children.
CREATE OR REPLACE FUNCTION public.check_vietsub_release() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    parent uuid;
    child uuid;
BEGIN
    IF TG_TABLE_NAME = 'titles' THEN
        IF TG_OP = 'UPDATE' AND OLD.status = NEW.status AND OLD.content_type = NEW.content_type THEN
            RETURN NULL;
        END IF;
        parent := NEW.id;
    ELSE
        IF TG_OP = 'UPDATE' AND OLD.status = NEW.status AND OLD.title_id = NEW.title_id THEN
            RETURN NULL;
        END IF;
        parent := NEW.title_id;
        child := NEW.id;
    END IF;

    PERFORM FROM public.episodes
    WHERE title_id = parent AND (child IS NULL OR id = child)
    ORDER BY id FOR NO KEY UPDATE;
    IF EXISTS (
        SELECT FROM public.titles t JOIN public.episodes e ON e.title_id = t.id
        LEFT JOIN public.released_episode_assets a ON a.episode_id = e.id
        WHERE t.id = parent AND t.status = 'PUBLISHED' AND e.status = 'PUBLISHED'
          AND (child IS NULL OR e.id = child) AND (
            a.asset_id IS NULL OR EXISTS (SELECT FROM public.video_admissions WHERE episode_id = e.id)
            OR EXISTS (SELECT FROM public.video_assets WHERE episode_id = e.id
                       AND status IN ('UPLOADED', 'QUEUED', 'PROCESSING'))
        )
    ) THEN
        RAISE EXCEPTION 'VIETSUB_REQUIRED' USING ERRCODE = 'P0247';
    END IF;
    RETURN NULL;
END $$;
