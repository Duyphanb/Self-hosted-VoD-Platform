-- Worker suggestions are optional, immutable output of exactly one READY transition.
ALTER TABLE public.video_assets ADD COLUMN chapter_candidates jsonb
    CHECK (chapter_candidates IS NULL OR (
        status = 'READY' AND octet_length(chapter_candidates::text) <= 131072
        AND jsonb_typeof(chapter_candidates) = 'object'
        AND chapter_candidates ?& ARRAY['status','chapters','jobId','attempt']
        AND chapter_candidates->>'status' IS NOT NULL
        AND chapter_candidates->>'status' IN ('FOUND','NONE','UNAVAILABLE','LIMIT','TIMEOUT','INVALID','UNMAPPED')
        AND CASE WHEN jsonb_typeof(chapter_candidates->'chapters') = 'array' THEN
            CASE WHEN chapter_candidates->>'status' = 'FOUND'
                THEN jsonb_array_length(chapter_candidates->'chapters') BETWEEN 1 AND 200
                ELSE jsonb_array_length(chapter_candidates->'chapters') = 0 END
            ELSE false END
    ));

CREATE FUNCTION public.guard_chapter_output() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.chapter_candidates IS NOT DISTINCT FROM NEW.chapter_candidates THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.chapter_candidates IS NULL THEN RETURN NEW; END IF;
    IF TG_OP <> 'UPDATE' OR OLD.status <> 'PROCESSING' OR NEW.status <> 'READY'
       OR has_table_privilege(current_user, TG_RELID, 'INSERT')
       OR NOT EXISTS (
           SELECT FROM public.encoding_jobs j WHERE j.video_asset_id = NEW.id
             AND j.id::text = NEW.chapter_candidates->>'jobId'
             AND j.attempt::text = NEW.chapter_candidates->>'attempt'
             AND NEW.hls_master_object_key = 'video-assets/' || NEW.id || '/attempt-' || j.attempt || '/master.m3u8'
       ) THEN
        RAISE EXCEPTION 'Invalid chapter output binding' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_chapter_output() FROM PUBLIC;
CREATE TRIGGER chapter_output BEFORE INSERT OR UPDATE OF chapter_candidates ON public.video_assets
    FOR EACH ROW EXECUTE FUNCTION public.guard_chapter_output();

-- The absence of a row is version zero. A confirmed empty set is a real snapshot.
CREATE FUNCTION public.marker_snapshot_valid(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, pg_temp AS $$
    SELECT octet_length(value::text) <= 131072 AND jsonb_typeof(value) = 'object'
        AND CASE WHEN jsonb_typeof(value->'chapters') = 'array' THEN
            jsonb_array_length(value->'chapters') <= 200
            AND value - ARRAY['opening','ending','chapters'] = '{}'::jsonb
            AND (NOT value ? 'opening' OR jsonb_typeof(value->'opening') = 'object')
            AND (NOT value ? 'ending' OR jsonb_typeof(value->'ending') = 'object')
            ELSE false END
$$;

CREATE TABLE public.video_marker_sets (
    asset_id uuid PRIMARY KEY REFERENCES public.video_assets(id) ON DELETE CASCADE,
    attempt integer NOT NULL CHECK (attempt > 0),
    revision bigint NOT NULL CHECK (revision > 0),
    confirmed_revision bigint NOT NULL CHECK (confirmed_revision BETWEEN 0 AND revision),
    draft jsonb CHECK (public.marker_snapshot_valid(draft)),
    own jsonb CHECK (public.marker_snapshot_valid(own)),
    carried jsonb CHECK (public.marker_snapshot_valid(carried)),
    source_asset_id uuid,
    source_attempt integer,
    source_revision bigint,
    FOREIGN KEY (asset_id, attempt) REFERENCES public.encoding_jobs(video_asset_id, attempt) ON DELETE CASCADE,
    CHECK (confirmed_revision > 0 OR (own IS NULL AND carried IS NULL)),
    CHECK ((carried IS NULL AND source_asset_id IS NULL AND source_attempt IS NULL AND source_revision IS NULL)
        OR (carried IS NOT NULL AND source_asset_id IS NOT NULL AND source_asset_id <> asset_id
            AND source_attempt IS NOT NULL AND source_attempt > 0 AND source_revision IS NOT NULL AND source_revision > 0))
);
REVOKE ALL ON public.video_marker_sets FROM PUBLIC;

CREATE FUNCTION public.guard_marker_edit() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.video_assets a JOIN public.encoding_jobs j ON j.video_asset_id = a.id
        WHERE a.id = NEW.asset_id AND a.status = 'READY' AND a.retired_at IS NULL AND j.status = 'READY'
          AND j.attempt = NEW.attempt
          AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || j.attempt || '/master.m3u8'
        FOR UPDATE OF a
    ) THEN
        RAISE EXCEPTION 'Invalid marker attempt' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.revision <> 1 OR NEW.confirmed_revision <> (CASE
                WHEN COALESCE(NEW.own, NEW.carried) IS NULL THEN 0 ELSE 1 END) THEN
            RAISE EXCEPTION 'Invalid initial revision' USING ERRCODE = '23514';
        END IF;
    ELSIF (NEW.asset_id, NEW.attempt) IS DISTINCT FROM (OLD.asset_id, OLD.attempt)
        OR NEW.revision <> OLD.revision + 1 OR NEW.confirmed_revision <> OLD.confirmed_revision +
            (CASE WHEN COALESCE(NEW.own, NEW.carried) IS DISTINCT FROM COALESCE(OLD.own, OLD.carried)
                THEN 1 ELSE 0 END) THEN
        RAISE EXCEPTION 'Invalid marker revision' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_marker_edit() FROM PUBLIC;
CREATE TRIGGER marker_edit BEFORE INSERT OR UPDATE ON public.video_marker_sets
    FOR EACH ROW EXECUTE FUNCTION public.guard_marker_edit();
