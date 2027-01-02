-- #371. Do not replay V18 on the shipped upgrade path. Only the isolated S5-first
-- installation has neither historical migration. Reject partial history or damaged schema.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.titles, public.episodes, public.video_assets IN ACCESS EXCLUSIVE MODE;

DO $markers$
DECLARE
    installed integer;
    observed_at timestamptz;
BEGIN
    SELECT count(*) INTO installed FROM public.flyway_schema_history WHERE success AND version IN ('18', '28');
    IF installed = 2 THEN
        IF (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND (
               (attrelid = 'public.titles'::regclass AND attname IN ('first_playable_at', 'first_playable_source'))
            OR (attrelid = 'public.episodes'::regclass
                AND attname IN ('first_playable_at', 'first_playable_kind', 'first_playable_group_id')))) <> 5
           OR (SELECT count(*) FROM pg_constraint WHERE convalidated AND (
               (conrelid = 'public.titles'::regclass AND conname = 'ck_titles_first_playable')
            OR (conrelid = 'public.episodes'::regclass AND conname = 'ck_episodes_first_playable'))) <> 2
           OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('O','A')
               AND tgfoid = to_regprocedure('public.record_first_playable()') AND (
                   (tgrelid = 'public.titles'::regclass AND tgname = 'title_published')
                OR (tgrelid = 'public.episodes'::regclass AND tgname = 'episode_published'))) <> 2 THEN
            RAISE EXCEPTION 'Incomplete P24a publication schema';
        END IF;
    ELSIF installed = 0 AND to_regprocedure('public.record_first_playable()') IS NULL THEN
        ALTER TABLE public.titles
            ADD COLUMN first_playable_at timestamptz,
            ADD COLUMN first_playable_source varchar(6),
            ADD CONSTRAINT ck_titles_first_playable CHECK (
                (first_playable_at IS NULL) = (first_playable_source IS NULL)
                AND first_playable_source IN ('LIVE', 'LEGACY')
            );

        ALTER TABLE public.episodes
            ADD COLUMN first_playable_at timestamptz,
            ADD COLUMN first_playable_kind varchar(6),
            ADD COLUMN first_playable_group_id uuid,
            ADD CONSTRAINT ck_episodes_first_playable CHECK (
                (first_playable_at IS NULL) = (first_playable_kind IS NULL)
                AND first_playable_kind IN ('LAUNCH', 'UPDATE', 'LEGACY')
                AND (first_playable_group_id IS NOT NULL) = (first_playable_kind IS NOT DISTINCT FROM 'UPDATE')
            );

        observed_at := clock_timestamp();
        WITH marked AS (
            UPDATE public.episodes e
            SET first_playable_at = observed_at, first_playable_kind = 'LEGACY'
            FROM public.titles t, public.released_episode_assets a
            WHERE t.id = e.title_id AND e.id = a.episode_id
              AND t.status = 'PUBLISHED' AND e.status = 'PUBLISHED'
            RETURNING e.title_id
        )
        UPDATE public.titles SET first_playable_at = observed_at, first_playable_source = 'LEGACY'
        WHERE id IN (SELECT title_id FROM marked);
    ELSE
        RAISE EXCEPTION 'Inconsistent P24a history';
    END IF;
END $markers$;

-- Both publication and activation already hold the title lock. The worker never calls this.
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
    ELSE
        parent_id := NEW.title_id;
        single_id := NEW.id;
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
REVOKE ALL ON FUNCTION public.record_first_playable() FROM PUBLIC;

DO $publish$
BEGIN
    IF NOT EXISTS (SELECT FROM public.flyway_schema_history WHERE version = '18' AND success) THEN
        CREATE TRIGGER title_published AFTER UPDATE OF status ON public.titles
        FOR EACH ROW WHEN (NEW.status = 'PUBLISHED' AND OLD.status <> NEW.status)
        EXECUTE FUNCTION public.record_first_playable();

        CREATE TRIGGER episode_published AFTER UPDATE OF status ON public.episodes
        FOR EACH ROW WHEN (NEW.status = 'PUBLISHED' AND OLD.status <> NEW.status AND NEW.first_playable_at IS NULL)
        EXECUTE FUNCTION public.record_first_playable();
    END IF;
END $publish$;

CREATE TRIGGER episode_activated AFTER UPDATE OF active_video_asset_id ON public.episodes
FOR EACH ROW WHEN (NEW.active_video_asset_id IS DISTINCT FROM OLD.active_video_asset_id
                   AND NEW.first_playable_at IS NULL)
EXECUTE FUNCTION public.record_first_playable();
