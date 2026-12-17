-- ADR-013 D5/D6/D13, ADR-015 D20. Drain and fence both writers before migration.
-- Fail fast on a conflicting session. Database locks alone cannot fence an old image after commit.
LOCK TABLE public.titles, public.episodes, public.video_assets, public.encoding_jobs IN ACCESS EXCLUSIVE MODE NOWAIT;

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

DO $backfill$
DECLARE
    observed_at constant timestamptz := clock_timestamp();
BEGIN
    WITH marked AS (
        UPDATE public.episodes e
        SET first_playable_at = observed_at, first_playable_kind = 'LEGACY'
        FROM public.titles t, public.current_episode_assets a
        WHERE t.id = e.title_id AND e.id = a.episode_id
          AND t.status = 'PUBLISHED' AND e.status = 'PUBLISHED'
        RETURNING e.title_id
    )
    UPDATE public.titles SET first_playable_at = observed_at, first_playable_source = 'LEGACY'
    WHERE id IN (SELECT title_id FROM marked);
END
$backfill$;

-- Invoker rights. Catalog publication already holds the title lock (episode writes take it first).
-- A newly inserted title or episode has no asset yet. Only a transition to published can qualify it.
-- The READY job trigger runs inside finish_ready, after both guarded updates, with all four locks held.
CREATE FUNCTION public.record_first_playable() RETURNS trigger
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
    JOIN public.current_episode_assets a ON a.episode_id = e.id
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

CREATE TRIGGER title_published AFTER UPDATE OF status ON public.titles
FOR EACH ROW WHEN (NEW.status = 'PUBLISHED' AND OLD.status <> NEW.status)
EXECUTE FUNCTION public.record_first_playable();

CREATE TRIGGER episode_published AFTER UPDATE OF status ON public.episodes
FOR EACH ROW WHEN (NEW.status = 'PUBLISHED' AND OLD.status <> NEW.status AND NEW.first_playable_at IS NULL)
EXECUTE FUNCTION public.record_first_playable();

CREATE TRIGGER job_ready AFTER UPDATE OF status ON public.encoding_jobs
FOR EACH ROW WHEN (NEW.status = 'READY' AND OLD.status = 'PROCESSING')
EXECUTE FUNCTION public.record_first_playable();

-- Only the schema owner can enter READY. The backend retains insert and relay/retry DML.
-- The worker's column grants alone cannot constrain transitions or protect already-terminal rows.
CREATE FUNCTION public.guard_encoding_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = TG_RELID)) THEN
        RETURN NEW;
    END IF;
    IF NEW.status = 'READY' AND OLD.status <> 'READY' THEN
        RAISE EXCEPTION 'READY requires fenced finish' USING ERRCODE = '42501';
    END IF;
    IF has_table_privilege(current_user, TG_RELID, 'INSERT') THEN
        RETURN NEW;
    END IF;
    IF NOT ((OLD.status = 'QUEUED' AND NEW.status IN ('PROCESSING', 'FAILED'))
            OR (OLD.status = 'PROCESSING' AND NEW.status = 'FAILED')) THEN
        RAISE EXCEPTION 'Invalid worker transition' USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'video_assets' THEN
        -- P09 report data only. No setting confers privileges. Clear the prior attempt on claim/refusal.
        NEW.source_streams := CASE WHEN OLD.status = 'PROCESSING'
            THEN nullif(current_setting('vod.failed_source_streams', true), '')::jsonb END;
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.guard_encoding_transition() FROM PUBLIC;

CREATE TRIGGER asset_transition BEFORE UPDATE ON public.video_assets
FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();
CREATE TRIGGER job_transition BEFORE UPDATE ON public.encoding_jobs
FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE FUNCTION public.finish_ready(
    p_asset uuid, p_job uuid, p_attempt integer, p_bucket text, p_master text,
    p_seconds integer, p_width integer, p_height integer, p_codec text, p_bitrate integer, p_streams jsonb
) RETURNS TABLE(outcome text, bucket text, master_key text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    parent_id uuid;
    episode uuid;
    asset_status text;
    job_status text;
    -- Match Java String.isBlank (including controls, excluding non-breaking spaces) for legacy HLS.
    whitespace constant text := U&'\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\1680'
        || U&'\2000\2001\2002\2003\2004\2005\2006\2008\2009\200A\2028\2029\205F\3000';
BEGIN
    -- Only immutable identities before the title lock. Revalidate every link while taking the locks.
    SELECT e.title_id, e.id INTO parent_id, episode
    FROM public.video_assets a JOIN public.episodes e ON e.id = a.episode_id
    WHERE a.id = p_asset;
    PERFORM id FROM public.titles WHERE id = parent_id FOR NO KEY UPDATE;
    PERFORM id FROM public.episodes WHERE id = episode AND title_id = parent_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'UNRESOLVED', NULL::text, NULL::text;
        RETURN;
    END IF;
    -- FOR UPDATE also fences the FK key-share check of a concurrent attempt insert.
    SELECT a.status, a.hls_bucket, a.hls_master_object_key INTO asset_status, bucket, master_key
    FROM public.video_assets a WHERE a.id = p_asset AND a.episode_id = episode FOR UPDATE;
    SELECT j.status INTO job_status FROM public.encoding_jobs j
    WHERE j.id = p_job AND j.video_asset_id = p_asset AND j.attempt = p_attempt FOR UPDATE;

    IF nullif(btrim(bucket, whitespace), '') IS NULL OR nullif(btrim(master_key, whitespace), '') IS NULL THEN
        bucket := NULL;
        master_key := NULL;
    END IF;
    IF asset_status IS NULL OR job_status IS NULL
            OR (asset_status = 'READY' AND job_status = 'READY' AND bucket IS NULL) THEN
        outcome := 'UNRESOLVED';
    ELSIF EXISTS (SELECT FROM public.encoding_jobs WHERE video_asset_id = p_asset AND attempt > p_attempt) THEN
        outcome := 'LOST';
    ELSIF asset_status = 'READY' AND job_status = 'READY' THEN
        outcome := CASE WHEN bucket = p_bucket AND master_key = p_master THEN 'COMPLETED' ELSE 'LOST' END;
    ELSIF asset_status = 'FAILED' AND job_status = 'FAILED' THEN
        outcome := 'LOST';
    ELSIF asset_status <> 'PROCESSING' OR job_status <> 'PROCESSING' THEN
        outcome := 'UNRESOLVED';
    ELSE
        IF (p_attempt > 0 AND nullif(btrim(p_bucket, whitespace), '') IS NOT NULL
            AND p_master = 'video-assets/' || p_asset || '/attempt-' || p_attempt || '/master.m3u8'
            AND p_seconds > 0 AND p_width > 0 AND p_height > 0 AND nullif(btrim(p_codec, whitespace), '') IS NOT NULL
            AND (p_bitrate IS NULL OR p_bitrate > 0)) IS NOT TRUE THEN
            RAISE EXCEPTION 'Invalid READY result' USING ERRCODE = '22023';
        END IF;
        UPDATE public.video_assets
        SET status = 'READY', hls_bucket = p_bucket, hls_master_object_key = p_master,
            duration_seconds = p_seconds, width = p_width, height = p_height, codec = p_codec, bitrate = p_bitrate,
            failure_reason = NULL, source_streams = p_streams, updated_at = CURRENT_TIMESTAMP
        WHERE id = p_asset AND episode_id = episode AND status = 'PROCESSING';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'READY asset update lost';
        END IF;
        UPDATE public.encoding_jobs
        SET status = 'READY', error_message = NULL, finished_at = CURRENT_TIMESTAMP
        WHERE id = p_job AND video_asset_id = p_asset AND attempt = p_attempt AND status = 'PROCESSING';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'READY job update lost';
        END IF;
        outcome := 'COMPLETED';
        bucket := p_bucket;
        master_key := p_master;
    END IF;
    RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION public.finish_ready(uuid, uuid, integer, text, text, integer, integer, integer, text, integer, jsonb)
    FROM PUBLIC;
