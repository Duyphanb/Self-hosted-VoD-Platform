CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

CREATE FUNCTION public.check_image_selection() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
    chosen text[];
    actual text[];
    target uuid := coalesce(NEW.version, OLD.version);
BEGIN
    -- Never move a variant between sets or mutate a published digest in place.
    IF TG_OP = 'UPDATE' THEN
        IF TG_TABLE_NAME <> 'title_image_sets' THEN
            RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(NEW) - ARRAY['is_current','superseded_at','purged_at']) IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['is_current','superseded_at','purged_at']) OR
           (NOT OLD.is_current AND NEW.is_current) OR
           (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) OR
           (OLD.purged_at IS NOT NULL AND NEW.purged_at IS DISTINCT FROM OLD.purged_at) THEN
            RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
        END IF;
    END IF;
    IF TG_TABLE_NAME LIKE 'title%' THEN
        SELECT selected INTO chosen FROM public.title_image_sets WHERE version = target;
        SELECT array_agg(variant ORDER BY variant) INTO actual FROM public.title_image_variants WHERE version = target;
    ELSE
        SELECT selected INTO chosen FROM public.asset_frame_sets WHERE version = target;
        SELECT array_agg(variant ORDER BY variant) INTO actual FROM public.asset_frame_variants WHERE version = target;
    END IF;
    -- Checking only the final IDs would allow DELETE + INSERT to replace bytes under a live version.
    IF TG_OP = 'DELETE' AND chosen IS NOT NULL THEN
        RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
    END IF;
    IF chosen IS NOT NULL AND actual IS DISTINCT FROM ARRAY(SELECT unnest(chosen) ORDER BY 1) THEN
        RAISE EXCEPTION 'Incomplete image set' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;

CREATE FUNCTION public.disk_fence(p_role text, p_owner uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM 1 FROM disk_domains WHERE name = 'media' FOR UPDATE;
    IF NOT EXISTS (SELECT FROM disk_ledger_holders
                   WHERE domain = 'media' AND role = p_role AND incarnation = p_owner) THEN
        RAISE EXCEPTION 'Superseded disk ledger holder' USING ERRCODE = 'P0190';
    END IF;
END
$$;

CREATE FUNCTION public.disk_reconcile(p_role text, p_owner uuid, live_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    DELETE FROM disk_reservations WHERE holder_role = p_role AND holder_incarnation = p_owner
        AND id <> ALL(live_ids);
END
$$;

CREATE FUNCTION public.disk_register(p_role text, p_owner uuid, capacity bigint, headroom bigint) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM 1 FROM disk_domains WHERE name = 'media' FOR UPDATE;
    DELETE FROM disk_reservations r USING disk_ledger_holders h
        WHERE h.role = p_role AND h.incarnation <> p_owner AND r.holder_role = h.role
          AND r.holder_incarnation = h.incarnation AND r.domain = 'media';
    INSERT INTO disk_ledger_holders(role, domain, incarnation, filesystem_bytes, headroom_bytes, registered_at)
    VALUES (p_role, 'media', p_owner, capacity, headroom, now())
    ON CONFLICT (role) DO UPDATE SET incarnation = p_owner, filesystem_bytes = capacity,
        headroom_bytes = headroom, admission_hold = false, registered_at = now()
    WHERE disk_ledger_holders.incarnation <> p_owner;
END
$$;

CREATE FUNCTION public.disk_release(p_role text, p_owner uuid, rid uuid, clear_hold boolean DEFAULT true) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    DELETE FROM disk_reservations WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    -- Finalized attempts release asynchronously and never own a subsequent attempt's hold.
    IF p_role = 'WORKER' AND clear_hold THEN
        UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
    END IF;
END
$$;

CREATE FUNCTION public.disk_report(p_role text, p_owner uuid, rid uuid, materialized bigint, subject uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    UPDATE disk_reservations SET materialized_bytes = materialized,
        subject_id = coalesce(subject, subject_id), updated_at = now()
        WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing disk reservation';
    END IF;
END
$$;

CREATE FUNCTION public.disk_reserve(p_role text, p_owner uuid, rid uuid, subject uuid, desired bigint, usable bigint, finalized boolean) RETURNS text
    LANGUAGE plpgsql
    AS $$
DECLARE
    previous bigint;
    holder disk_ledger_holders%ROWTYPE;
    owed numeric;
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    SELECT * INTO STRICT holder FROM disk_ledger_holders WHERE role = p_role AND incarnation = p_owner;
    SELECT reserved_bytes INTO previous FROM disk_reservations
        WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner
          AND (p_role = 'BACKEND' OR subject_id = subject);
    IF previous IS NULL THEN
        IF (SELECT mode FROM disk_domains WHERE name = 'media') = 'PAUSED' THEN
            IF p_role = 'WORKER' THEN
                UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
            END IF;
            RETURN 'PAUSED';
        END IF;
        IF EXISTS (SELECT FROM disk_ledger_holders WHERE role <> p_role AND admission_hold) THEN
            RETURN 'SHORT';
        END IF;
        IF p_role = 'WORKER' THEN
            UPDATE disk_ledger_holders SET admission_hold = true WHERE role = p_role AND incarnation = p_owner;
        END IF;
    END IF;

    IF desired > coalesce(previous, 0) THEN
        IF EXISTS (SELECT FROM disk_ledger_holders WHERE domain = 'media'
                   AND (filesystem_bytes <> holder.filesystem_bytes OR headroom_bytes <> holder.headroom_bytes)) THEN
            RETURN 'MISMATCH';
        END IF;
        SELECT coalesce(sum(reserved_bytes - materialized_bytes), 0) INTO owed
            FROM disk_reservations WHERE domain = 'media';
        IF usable IS NULL OR usable::numeric - holder.headroom_bytes - owed < desired - coalesce(previous, 0) THEN
            RETURN 'SHORT';
        END IF;
    END IF;

    IF previous IS NULL THEN
        INSERT INTO disk_reservations (id, domain, kind, holder_role, holder_incarnation, subject_id,
                                       reserved_bytes, created_at, updated_at)
        VALUES (rid, 'media', CASE WHEN p_role = 'BACKEND' THEN 'UPLOAD_REQUEST' ELSE 'ENCODE_JOB' END,
                p_role, p_owner, subject, desired, now(), now());
    ELSE
        UPDATE disk_reservations SET reserved_bytes = desired, updated_at = now()
            WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    END IF;
    IF finalized AND p_role = 'WORKER' THEN
        UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
    END IF;
    RETURN 'GRANTED';
END
$$;

CREATE FUNCTION public.finish_ready(p_asset uuid, p_job uuid, p_attempt integer, p_bucket text, p_master text, p_seconds integer, p_width integer, p_height integer, p_codec text, p_bitrate integer, p_streams jsonb) RETURNS TABLE(outcome text, bucket text, master_key text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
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

CREATE FUNCTION public.frame_discardable(job uuid, token uuid) RETURNS boolean
    LANGUAGE sql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
    SELECT EXISTS (
        SELECT FROM public.image_version_history v JOIN public.encoding_jobs j ON j.id = v.job_id
        WHERE v.version = token AND v.job_id = job AND NOT v.published AND j.status IN ('READY', 'FAILED')
    )
$$;

CREATE FUNCTION public.guard_encoding_transition() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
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

CREATE FUNCTION public.publish_frame(asset uuid, job uuid, n integer, token uuid, manifest jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    variants jsonb := manifest->'variants';
    chosen text[];
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.image_version_history v
        JOIN public.disk_reservations r ON r.id = v.reservation_id AND r.holder_incarnation = v.incarnation
        JOIN public.disk_ledger_holders h ON h.role = r.holder_role AND h.incarnation = v.incarnation
        JOIN public.encoding_jobs j ON j.id = v.job_id AND j.id = r.subject_id
        JOIN public.video_assets a ON a.id = j.video_asset_id
        WHERE v.version = token AND NOT v.published AND j.id = job AND j.attempt = n AND a.id = asset
          AND r.kind = 'ENCODE_JOB' AND h.role = 'WORKER' AND j.status = 'READY' AND a.status = 'READY'
          AND a.xmin = pg_current_xact_id()::xid AND j.xmin = pg_current_xact_id()::xid
          AND a.hls_master_object_key = 'video-assets/' || asset || '/attempt-' || n || '/master.m3u8'
          AND NOT EXISTS (SELECT FROM public.encoding_jobs newer
                          WHERE newer.video_asset_id = asset AND newer.attempt > n)
    ) THEN
        RAISE EXCEPTION 'Unfenced frame publication' USING ERRCODE = '23514';
    END IF;
    IF (jsonb_typeof(variants) = 'array' AND jsonb_array_length(variants) BETWEEN 1 AND 3) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid frame inventory' USING ERRCODE = '23514';
    END IF;
    SELECT array_agg(item->>'id') INTO chosen FROM jsonb_array_elements(variants) item;
    INSERT INTO public.asset_frame_sets(version, video_asset_id, attempt, segment, anchor_pts, frame_pts,
        time_base_num, time_base_den, requested_us, actual_us, algorithm, selected)
    VALUES (token, asset, n, (manifest->>'segment')::integer, (manifest->>'anchor')::bigint,
        (manifest->>'pts')::bigint, 1, 90000, (manifest->>'requestedUs')::bigint,
        (manifest->>'actualUs')::bigint, 'T1-v1', chosen);
    INSERT INTO public.asset_frame_variants(version, video_asset_id, attempt, variant, width, height, byte_length, sha256)
    SELECT token, asset, n, item->>'id', (item->>'width')::integer, (item->>'height')::integer,
           (item->>'length')::integer, decode(item->>'sha256', 'hex')
    FROM jsonb_array_elements(variants) item;
    SET CONSTRAINTS public.frame_selection, public.frame_completeness IMMEDIATE;
END
$$;

CREATE FUNCTION public.record_first_playable() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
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

CREATE FUNCTION public.remember_image_version() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    IF TG_TABLE_NAME = 'asset_frame_sets' THEN
        UPDATE public.image_version_history h SET published = true
        WHERE h.version = NEW.version AND NOT h.published AND EXISTS (
            SELECT FROM public.encoding_jobs j WHERE j.id = h.job_id AND j.video_asset_id = NEW.video_asset_id
                AND j.attempt = NEW.attempt);
        IF FOUND THEN RETURN NEW; END IF;
    END IF;
    INSERT INTO public.image_version_history(version, published) VALUES (NEW.version, true);
    RETURN NEW;
END
$$;

CREATE FUNCTION public.reserve_frame(asset uuid, job uuid, n integer, reservation uuid) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    token uuid;
BEGIN
    INSERT INTO public.image_version_history(version, job_id, reservation_id, incarnation, published)
    SELECT gen_random_uuid(), job, r.id, r.holder_incarnation, false
    FROM public.encoding_jobs j JOIN public.video_assets a ON j.video_asset_id = a.id
    JOIN public.disk_reservations r ON r.subject_id = j.id AND r.kind = 'ENCODE_JOB' AND r.id = reservation
    JOIN public.disk_ledger_holders h ON h.role = r.holder_role AND h.incarnation = r.holder_incarnation
    WHERE j.id = job AND j.attempt = n AND a.id = asset AND a.status = 'PROCESSING' AND j.status = 'PROCESSING'
      AND h.role = 'WORKER' AND NOT EXISTS (
          SELECT FROM public.encoding_jobs newer WHERE newer.video_asset_id = asset AND newer.attempt > n)
    RETURNING version INTO token;
    RETURN token;
END
$$;

CREATE TABLE public.asset_frame_sets (
    version uuid NOT NULL,
    video_asset_id uuid NOT NULL,
    attempt integer NOT NULL,
    segment integer NOT NULL,
    anchor_pts bigint NOT NULL,
    frame_pts bigint NOT NULL,
    time_base_num integer NOT NULL,
    time_base_den integer NOT NULL,
    requested_us bigint NOT NULL,
    actual_us bigint NOT NULL,
    algorithm text NOT NULL,
    selected text[] NOT NULL,
    CONSTRAINT asset_frame_sets_actual_us_check CHECK ((actual_us >= 0)),
    CONSTRAINT asset_frame_sets_algorithm_check CHECK ((btrim(algorithm) <> ''::text)),
    CONSTRAINT asset_frame_sets_requested_us_check CHECK ((requested_us >= 0)),
    CONSTRAINT asset_frame_sets_segment_check CHECK ((segment >= 0)),
    CONSTRAINT asset_frame_sets_selected_check CHECK (('w320'::text = ANY (selected))),
    CONSTRAINT asset_frame_sets_time_base_den_check CHECK ((time_base_den > 0)),
    CONSTRAINT asset_frame_sets_time_base_num_check CHECK ((time_base_num > 0))
);

CREATE TABLE public.asset_frame_variants (
    version uuid NOT NULL,
    video_asset_id uuid NOT NULL,
    attempt integer NOT NULL,
    variant text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    byte_length integer NOT NULL,
    sha256 bytea NOT NULL,
    object_key text GENERATED ALWAYS AS ((((((((('video-assets/'::text || (video_asset_id)::text) || '/attempt-'::text) || (attempt)::text) || '/frames/'::text) || (version)::text) || '/'::text) || variant) || '.webp'::text)) STORED,
    CONSTRAINT asset_frame_variants_byte_length_check CHECK ((byte_length > 0)),
    CONSTRAINT asset_frame_variants_check CHECK ((((variant = 'w320'::text) AND (width = 320) AND (height = 180) AND (byte_length <= (40 * 1024))) OR ((variant = 'w640'::text) AND (width = 640) AND (height = 360) AND (byte_length <= (100 * 1024))) OR ((variant = 'w960'::text) AND (width = 960) AND (height = 540) AND (byte_length <= (180 * 1024))))),
    CONSTRAINT asset_frame_variants_sha256_check CHECK ((octet_length(sha256) = 32))
);

CREATE TABLE public.auth_sessions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone
);

CREATE TABLE public.continue_watching_hidden (
    user_id uuid NOT NULL,
    title_id uuid NOT NULL,
    hidden_at timestamp with time zone NOT NULL
);

CREATE TABLE public.video_assets (
    id uuid NOT NULL,
    episode_id uuid NOT NULL,
    raw_bucket character varying(100) NOT NULL,
    raw_object_key character varying(512) NOT NULL,
    hls_bucket character varying(100),
    hls_master_object_key character varying(512),
    status character varying(20) NOT NULL,
    duration_seconds integer,
    width integer,
    height integer,
    codec character varying(100),
    bitrate integer,
    failure_reason text,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    source_streams jsonb,
    CONSTRAINT ck_video_assets_source_streams CHECK (((source_streams IS NULL) OR
CASE
    WHEN (jsonb_typeof(source_streams) = 'array'::text) THEN (jsonb_array_length(source_streams) <= 32)
    ELSE false
END)),
    CONSTRAINT video_assets_status_check CHECK (((status)::text = ANY ((ARRAY['UPLOADED'::character varying, 'QUEUED'::character varying, 'PROCESSING'::character varying, 'READY'::character varying, 'FAILED'::character varying])::text[])))
);

CREATE VIEW public.current_episode_assets AS
 SELECT DISTINCT ON (episode_id) episode_id,
    id AS asset_id,
    duration_seconds
   FROM public.video_assets
  WHERE ((status)::text = 'READY'::text)
  ORDER BY episode_id, created_at DESC, id DESC;

CREATE TABLE public.custom_list_items (
    list_id uuid NOT NULL,
    title_id uuid NOT NULL,
    added_at timestamp with time zone NOT NULL
);

CREATE TABLE public.custom_lists (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_custom_lists_name CHECK (((name)::text <> ''::text))
);

CREATE TABLE public.disk_domains (
    name character varying(32) NOT NULL,
    mode character varying(16) NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT disk_domains_mode_check CHECK (((mode)::text = ANY ((ARRAY['OPEN'::character varying, 'PAUSED'::character varying])::text[])))
);

CREATE TABLE public.disk_ledger_holders (
    role character varying(16) NOT NULL,
    domain character varying(32) NOT NULL,
    incarnation uuid NOT NULL,
    filesystem_bytes bigint NOT NULL,
    headroom_bytes bigint NOT NULL,
    admission_hold boolean DEFAULT false NOT NULL,
    registered_at timestamp with time zone NOT NULL,
    CONSTRAINT disk_ledger_holders_filesystem_bytes_check CHECK ((filesystem_bytes > 0)),
    CONSTRAINT disk_ledger_holders_headroom_bytes_check CHECK ((headroom_bytes > 0)),
    CONSTRAINT disk_ledger_holders_role_check CHECK (((role)::text = ANY ((ARRAY['BACKEND'::character varying, 'WORKER'::character varying])::text[])))
);

CREATE TABLE public.disk_reservations (
    id uuid NOT NULL,
    domain character varying(32) NOT NULL,
    kind character varying(20) NOT NULL,
    holder_role character varying(16) NOT NULL,
    holder_incarnation uuid NOT NULL,
    subject_id uuid,
    reserved_bytes bigint NOT NULL,
    materialized_bytes bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT disk_reservations_check CHECK (((materialized_bytes >= 0) AND (materialized_bytes <= reserved_bytes))),
    CONSTRAINT disk_reservations_check1 CHECK ((((kind)::text = 'UPLOAD_SESSION'::text) = ((holder_role)::text = 'SESSION'::text))),
    CONSTRAINT disk_reservations_holder_role_check CHECK (((holder_role)::text = ANY ((ARRAY['BACKEND'::character varying, 'WORKER'::character varying, 'SESSION'::character varying])::text[]))),
    CONSTRAINT disk_reservations_kind_check CHECK (((kind)::text = ANY ((ARRAY['UPLOAD_REQUEST'::character varying, 'UPLOAD_SESSION'::character varying, 'ENCODE_JOB'::character varying, 'SANDBOX_JOB'::character varying])::text[]))),
    CONSTRAINT disk_reservations_reserved_bytes_check CHECK ((reserved_bytes > 0))
);

CREATE TABLE public.encoding_jobs (
    id uuid NOT NULL,
    video_asset_id uuid NOT NULL,
    status character varying(20) NOT NULL,
    attempt integer NOT NULL,
    error_message text,
    queued_at timestamp with time zone NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    published_at timestamp with time zone,
    CONSTRAINT encoding_jobs_attempt_check CHECK ((attempt >= 1)),
    CONSTRAINT encoding_jobs_status_check CHECK (((status)::text = ANY ((ARRAY['QUEUED'::character varying, 'PROCESSING'::character varying, 'READY'::character varying, 'FAILED'::character varying])::text[])))
);

CREATE TABLE public.episodes (
    id uuid NOT NULL,
    title_id uuid NOT NULL,
    ordinal integer NOT NULL,
    display_label character varying(50),
    name character varying(255),
    synopsis text,
    status character varying(20) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    first_playable_at timestamp with time zone,
    first_playable_kind character varying(6),
    first_playable_group_id uuid,
    CONSTRAINT ck_episodes_first_playable CHECK ((((first_playable_at IS NULL) = (first_playable_kind IS NULL)) AND ((first_playable_kind)::text = ANY ((ARRAY['LAUNCH'::character varying, 'UPDATE'::character varying, 'LEGACY'::character varying])::text[])) AND ((first_playable_group_id IS NOT NULL) = (NOT ((first_playable_kind)::text IS DISTINCT FROM 'UPDATE'::text))))),
    CONSTRAINT episodes_ordinal_check CHECK ((ordinal > 0)),
    CONSTRAINT episodes_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[])))
);

CREATE TABLE public.franchises (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    slug character varying(255) NOT NULL,
    description text,
    poster_object_key character varying(512),
    status character varying(20) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT franchises_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[])))
);

CREATE TABLE public.genres (
    id uuid NOT NULL,
    name character varying(100) NOT NULL,
    slug character varying(120) NOT NULL
);

CREATE TABLE public.image_version_history (
    version uuid NOT NULL,
    job_id uuid,
    reservation_id uuid,
    incarnation uuid,
    published boolean NOT NULL,
    CONSTRAINT image_version_history_check CHECK ((published OR ((job_id IS NOT NULL) AND (reservation_id IS NOT NULL) AND (incarnation IS NOT NULL))))
);

CREATE TABLE public.library_entries (
    user_id uuid NOT NULL,
    title_id uuid NOT NULL,
    status character varying(16) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT library_entries_status_check CHECK (((status)::text = ANY ((ARRAY['PLANNING'::character varying, 'WATCHING'::character varying, 'COMPLETED'::character varying, 'PAUSED'::character varying, 'DROPPED'::character varying, 'REWATCHING'::character varying])::text[])))
);

CREATE TABLE public.people (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    slug character varying(255) NOT NULL
);

CREATE TABLE public.playback_progress (
    user_id uuid NOT NULL,
    episode_id uuid NOT NULL,
    current_seconds integer NOT NULL,
    duration_seconds integer,
    finished boolean DEFAULT false NOT NULL,
    last_played_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT playback_progress_current_seconds_check CHECK ((current_seconds >= 0)),
    CONSTRAINT playback_progress_duration_seconds_check CHECK ((duration_seconds >= 0))
);

CREATE TABLE public.progress_generations (
    user_id uuid NOT NULL,
    generation bigint NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT progress_generations_generation_check CHECK ((generation >= 0))
);

CREATE TABLE public.ratings (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    title_id uuid NOT NULL,
    rating numeric(3,1) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT ck_ratings_rating CHECK (((rating >= 1.0) AND (rating <= 10.0)))
);

CREATE TABLE public.refresh_tokens (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    token_hash character varying(255) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone NOT NULL,
    session_id uuid
);

CREATE TABLE public.roles (
    id smallint NOT NULL,
    name character varying(50) NOT NULL
);

CREATE SEQUENCE public.roles_id_seq
    AS smallint
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.roles_id_seq OWNED BY public.roles.id;

CREATE TABLE public.title_aliases (
    id uuid NOT NULL,
    title_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    locale character varying(35),
    kind character varying(20) DEFAULT 'OTHER'::character varying NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT title_aliases_kind_check CHECK (((kind)::text = ANY ((ARRAY['ORIGINAL'::character varying, 'LOCALIZED'::character varying, 'ROMAJI'::character varying, 'NATIVE'::character varying, 'ENGLISH'::character varying, 'SYNONYM'::character varying, 'OTHER'::character varying])::text[]))),
    CONSTRAINT title_aliases_name_check CHECK (((char_length((name)::text) >= 1) AND (char_length((name)::text) <= 255)))
);

CREATE TABLE public.title_credits (
    title_id uuid NOT NULL,
    person_id uuid NOT NULL,
    credit_role character varying(20) NOT NULL,
    sort_order integer,
    CONSTRAINT title_credits_credit_role_check CHECK (((credit_role)::text = ANY ((ARRAY['ACTOR'::character varying, 'DIRECTOR'::character varying])::text[])))
);

CREATE TABLE public.title_genres (
    title_id uuid NOT NULL,
    genre_id uuid NOT NULL
);

CREATE TABLE public.title_image_sets (
    version uuid NOT NULL,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    is_current boolean NOT NULL,
    published_at timestamp with time zone NOT NULL,
    superseded_at timestamp with time zone,
    purged_at timestamp with time zone,
    selected text[] NOT NULL,
    CONSTRAINT title_image_sets_check CHECK ((is_current = (superseded_at IS NULL))),
    CONSTRAINT title_image_sets_check1 CHECK ((superseded_at >= published_at)),
    CONSTRAINT title_image_sets_check2 CHECK (((purged_at IS NULL) OR ((NOT is_current) AND (purged_at >= superseded_at)))),
    CONSTRAINT title_image_sets_check3 CHECK ((
CASE kind
    WHEN 'poster'::text THEN 'p192'::text
    ELSE 'w320'::text
END = ANY (selected))),
    CONSTRAINT title_image_sets_kind_check CHECK ((kind = ANY (ARRAY['poster'::text, 'backdrop'::text])))
);

CREATE TABLE public.title_image_variants (
    version uuid NOT NULL,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    variant text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    byte_length integer NOT NULL,
    sha256 bytea NOT NULL,
    object_key text GENERATED ALWAYS AS ((((((((('titles/'::text || (title_id)::text) || '/'::text) || kind) || '/'::text) || (version)::text) || '/'::text) || variant) || '.webp'::text)) STORED,
    CONSTRAINT title_image_variants_byte_length_check CHECK ((byte_length > 0)),
    CONSTRAINT title_image_variants_check CHECK (
CASE
    WHEN (kind = 'poster'::text) THEN (((variant = 'p192'::text) AND (width = 192) AND (height = 288) AND (byte_length <= (36 * 1024))) OR ((variant = 'p384'::text) AND (width = 384) AND (height = 576) AND (byte_length <= (80 * 1024))) OR ((variant = 'p576'::text) AND (width = 576) AND (height = 864) AND (byte_length <= (144 * 1024))))
    ELSE (((variant = 'w320'::text) AND (width = 320) AND (height = 180) AND (byte_length <= (40 * 1024))) OR ((variant = 'w640'::text) AND (width = 640) AND (height = 360) AND (byte_length <= (100 * 1024))) OR ((variant = 'w960'::text) AND (width = 960) AND (height = 540) AND (byte_length <= (180 * 1024))) OR ((variant = 'w1440'::text) AND (width = 1440) AND (height = 810) AND (byte_length <= (300 * 1024))) OR ((variant = 'w1920'::text) AND (width = 1920) AND (height = 1080) AND (byte_length <= (450 * 1024))))
END),
    CONSTRAINT title_image_variants_sha256_check CHECK ((octet_length(sha256) = 32))
);

CREATE TABLE public.title_search_documents (
    title_id uuid NOT NULL,
    document tsvector NOT NULL,
    index_version integer NOT NULL,
    rebuilt_at timestamp with time zone NOT NULL
);

CREATE TABLE public.title_search_names (
    id uuid NOT NULL,
    title_id uuid,
    source character varying(20) NOT NULL,
    alias_id uuid,
    name character varying(255) NOT NULL,
    exact_key text NOT NULL COLLATE pg_catalog."C",
    folded_key text NOT NULL COLLATE pg_catalog."C",
    compact_key text NOT NULL COLLATE pg_catalog."C",
    index_version integer NOT NULL,
    franchise_id uuid,
    CONSTRAINT ck_title_search_names_source CHECK ((((title_id IS NOT NULL) AND (franchise_id IS NULL) AND ((((source)::text = 'DISPLAY_TITLE'::text) AND (alias_id IS NULL)) OR (((source)::text = 'ALIAS'::text) AND (alias_id IS NOT NULL)))) OR ((title_id IS NULL) AND (franchise_id IS NOT NULL) AND ((source)::text = 'FRANCHISE_NAME'::text) AND (alias_id IS NULL))))
);

CREATE TABLE public.titles (
    id uuid NOT NULL,
    title character varying(255) NOT NULL,
    slug character varying(255) NOT NULL,
    description text NOT NULL,
    release_year integer,
    maturity_rating character varying(20),
    poster_object_key character varying(512),
    status character varying(20) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    content_type character varying(20) NOT NULL,
    part_label character varying(100),
    franchise_id uuid,
    franchise_order integer,
    franchise_role character varying(16),
    first_playable_at timestamp with time zone,
    first_playable_source character varying(6),
    expected_episode_count integer,
    CONSTRAINT ck_titles_content_type CHECK (((content_type)::text = ANY ((ARRAY['MOVIE'::character varying, 'TV_SEASON'::character varying, 'OVA'::character varying, 'ONA'::character varying, 'SPECIAL'::character varying])::text[]))),
    CONSTRAINT ck_titles_expected_episode_count CHECK (((expected_episode_count IS NULL) OR (((content_type)::text <> 'MOVIE'::text) AND (expected_episode_count > 0)))),
    CONSTRAINT ck_titles_first_playable CHECK ((((first_playable_at IS NULL) = (first_playable_source IS NULL)) AND ((first_playable_source)::text = ANY ((ARRAY['LIVE'::character varying, 'LEGACY'::character varying])::text[])))),
    CONSTRAINT ck_titles_franchise_membership CHECK ((((franchise_id IS NULL) AND (franchise_order IS NULL)) OR ((franchise_id IS NOT NULL) AND (franchise_order IS NOT NULL) AND (franchise_order > 0)))),
    CONSTRAINT ck_titles_franchise_role CHECK (((franchise_role IS NULL) OR ((franchise_id IS NOT NULL) AND ((franchise_role)::text = ANY ((ARRAY['MAIN'::character varying, 'SIDE_STORY'::character varying, 'SPIN_OFF'::character varying, 'SPECIAL'::character varying, 'RECAP'::character varying, 'ALTERNATIVE'::character varying])::text[]))))),
    CONSTRAINT titles_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[])))
);

CREATE TABLE public.user_roles (
    user_id uuid NOT NULL,
    role_id smallint NOT NULL
);

CREATE TABLE public.users (
    id uuid NOT NULL,
    email character varying(320) NOT NULL,
    password_hash character varying(255) NOT NULL,
    display_name character varying(100) NOT NULL,
    status character varying(20) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    auth_epoch integer DEFAULT 0 NOT NULL,
    CONSTRAINT users_status_check CHECK (((status)::text = ANY ((ARRAY['ACTIVE'::character varying, 'DISABLED'::character varying])::text[])))
);

CREATE VIEW public.viewer_image_variants AS
 SELECT t.id AS owner_id,
    v.kind,
    v.version,
    v.variant,
    v.width,
    v.height,
    v.byte_length,
    v.sha256,
    v.object_key
   FROM ((public.titles t
     JOIN public.title_image_sets s ON ((s.title_id = t.id)))
     JOIN public.title_image_variants v ON ((v.version = s.version)))
  WHERE (((t.status)::text = 'PUBLISHED'::text) AND s.is_current)
UNION ALL
 SELECT e.id AS owner_id,
    'frame'::text AS kind,
    v.version,
    v.variant,
    v.width,
    v.height,
    v.byte_length,
    v.sha256,
    v.object_key
   FROM ((((public.episodes e
     JOIN public.titles t ON ((t.id = e.title_id)))
     JOIN public.current_episode_assets c ON ((c.episode_id = e.id)))
     JOIN public.video_assets a ON ((a.id = c.asset_id)))
     JOIN public.asset_frame_variants v ON (((v.video_asset_id = a.id) AND ((a.hls_master_object_key)::text = (((('video-assets/'::text || a.id) || '/attempt-'::text) || v.attempt) || '/master.m3u8'::text)))))
  WHERE (((e.status)::text = 'PUBLISHED'::text) AND ((t.status)::text = 'PUBLISHED'::text));

CREATE TABLE public.watch_history (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    episode_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    last_watched_at timestamp with time zone NOT NULL,
    completed_at timestamp with time zone
);

ALTER TABLE ONLY public.roles ALTER COLUMN id SET DEFAULT nextval('public.roles_id_seq'::regclass);

ALTER TABLE ONLY public.asset_frame_sets
    ADD CONSTRAINT asset_frame_sets_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.asset_frame_sets
    ADD CONSTRAINT asset_frame_sets_version_video_asset_id_attempt_key UNIQUE (version, video_asset_id, attempt);

ALTER TABLE ONLY public.asset_frame_sets
    ADD CONSTRAINT asset_frame_sets_video_asset_id_attempt_key UNIQUE (video_asset_id, attempt);

ALTER TABLE ONLY public.asset_frame_variants
    ADD CONSTRAINT asset_frame_variants_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY public.asset_frame_variants
    ADD CONSTRAINT asset_frame_variants_pkey PRIMARY KEY (version, variant);

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.continue_watching_hidden
    ADD CONSTRAINT continue_watching_hidden_pkey PRIMARY KEY (user_id, title_id);

ALTER TABLE ONLY public.custom_list_items
    ADD CONSTRAINT custom_list_items_pkey PRIMARY KEY (list_id, title_id);

ALTER TABLE ONLY public.custom_lists
    ADD CONSTRAINT custom_lists_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.disk_domains
    ADD CONSTRAINT disk_domains_pkey PRIMARY KEY (name);

ALTER TABLE ONLY public.disk_ledger_holders
    ADD CONSTRAINT disk_ledger_holders_pkey PRIMARY KEY (role);

ALTER TABLE ONLY public.disk_reservations
    ADD CONSTRAINT disk_reservations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.encoding_jobs
    ADD CONSTRAINT encoding_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT episodes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.franchises
    ADD CONSTRAINT franchises_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.genres
    ADD CONSTRAINT genres_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.image_version_history
    ADD CONSTRAINT image_version_history_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.library_entries
    ADD CONSTRAINT library_entries_pkey PRIMARY KEY (user_id, title_id);

ALTER TABLE ONLY public.people
    ADD CONSTRAINT people_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.playback_progress
    ADD CONSTRAINT playback_progress_pkey PRIMARY KEY (user_id, episode_id);

ALTER TABLE ONLY public.progress_generations
    ADD CONSTRAINT progress_generations_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.ratings
    ADD CONSTRAINT ratings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.refresh_tokens
    ADD CONSTRAINT refresh_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.title_aliases
    ADD CONSTRAINT title_aliases_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.title_credits
    ADD CONSTRAINT title_credits_pkey PRIMARY KEY (title_id, person_id, credit_role);

ALTER TABLE ONLY public.title_genres
    ADD CONSTRAINT title_genres_pkey PRIMARY KEY (title_id, genre_id);

ALTER TABLE ONLY public.title_image_sets
    ADD CONSTRAINT title_image_sets_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.title_image_sets
    ADD CONSTRAINT title_image_sets_version_title_id_kind_key UNIQUE (version, title_id, kind);

ALTER TABLE ONLY public.title_image_variants
    ADD CONSTRAINT title_image_variants_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY public.title_image_variants
    ADD CONSTRAINT title_image_variants_pkey PRIMARY KEY (version, variant);

ALTER TABLE ONLY public.title_search_documents
    ADD CONSTRAINT title_search_documents_pkey PRIMARY KEY (title_id);

ALTER TABLE ONLY public.title_search_names
    ADD CONSTRAINT title_search_names_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.titles
    ADD CONSTRAINT titles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (user_id, role_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.encoding_jobs
    ADD CONSTRAINT ux_encoding_jobs_asset_attempt UNIQUE (video_asset_id, attempt);

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT ux_episodes_title_ordinal UNIQUE (title_id, ordinal) DEFERRABLE;

ALTER TABLE ONLY public.franchises
    ADD CONSTRAINT ux_franchises_slug UNIQUE (slug);

ALTER TABLE ONLY public.genres
    ADD CONSTRAINT ux_genres_name UNIQUE (name);

ALTER TABLE ONLY public.genres
    ADD CONSTRAINT ux_genres_slug UNIQUE (slug);

ALTER TABLE ONLY public.people
    ADD CONSTRAINT ux_people_slug UNIQUE (slug);

ALTER TABLE ONLY public.ratings
    ADD CONSTRAINT ux_ratings_user_title UNIQUE (user_id, title_id);

ALTER TABLE ONLY public.refresh_tokens
    ADD CONSTRAINT ux_refresh_tokens_token_hash UNIQUE (token_hash);

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT ux_roles_name UNIQUE (name);

ALTER TABLE ONLY public.title_aliases
    ADD CONSTRAINT ux_title_aliases_title_name UNIQUE (title_id, name);

ALTER TABLE ONLY public.title_search_names
    ADD CONSTRAINT ux_title_search_names_franchise UNIQUE (franchise_id);

ALTER TABLE ONLY public.titles
    ADD CONSTRAINT ux_titles_franchise_order UNIQUE (franchise_id, franchise_order) DEFERRABLE;

ALTER TABLE ONLY public.titles
    ADD CONSTRAINT ux_titles_slug UNIQUE (slug);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT ux_users_email UNIQUE (email);

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT ux_video_assets_raw_object UNIQUE (raw_bucket, raw_object_key);

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT ux_watch_history_user_episode UNIQUE (user_id, episode_id);

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT video_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_pkey PRIMARY KEY (id);

CREATE INDEX ix_auth_sessions_ended ON public.auth_sessions USING btree (LEAST(expires_at, revoked_at), id);

CREATE INDEX ix_auth_sessions_user_created ON public.auth_sessions USING btree (user_id, created_at, id);

CREATE INDEX ix_disk_reservations_holder ON public.disk_reservations USING btree (holder_role, holder_incarnation);

CREATE INDEX ix_encoding_jobs_status ON public.encoding_jobs USING btree (status);

CREATE INDEX ix_encoding_jobs_video_asset_id ON public.encoding_jobs USING btree (video_asset_id);

CREATE INDEX ix_people_name ON public.people USING btree (name);

CREATE INDEX ix_playback_progress_user_last_played ON public.playback_progress USING btree (user_id, last_played_at DESC, episode_id DESC);

CREATE INDEX ix_ratings_title_id ON public.ratings USING btree (title_id);

CREATE INDEX ix_refresh_tokens_expires_at ON public.refresh_tokens USING btree (expires_at);

CREATE INDEX ix_refresh_tokens_session_id ON public.refresh_tokens USING btree (session_id);

CREATE INDEX ix_refresh_tokens_user_id ON public.refresh_tokens USING btree (user_id);

CREATE INDEX ix_title_credits_person_id ON public.title_credits USING btree (person_id);

CREATE INDEX ix_title_credits_role ON public.title_credits USING btree (credit_role);

CREATE INDEX ix_title_search_documents_document ON public.title_search_documents USING gin (document);

CREATE INDEX ix_title_search_names_alias_id ON public.title_search_names USING btree (alias_id);

CREATE INDEX ix_title_search_names_compact_key ON public.title_search_names USING btree (compact_key);

CREATE INDEX ix_title_search_names_exact_key ON public.title_search_names USING btree (exact_key);

CREATE INDEX ix_title_search_names_folded_key ON public.title_search_names USING btree (folded_key);

CREATE INDEX ix_title_search_names_title_id ON public.title_search_names USING btree (title_id);

CREATE INDEX ix_titles_release_year ON public.titles USING btree (release_year);

CREATE INDEX ix_titles_status ON public.titles USING btree (status);

CREATE INDEX ix_users_status ON public.users USING btree (status);

CREATE INDEX ix_video_assets_episode_id ON public.video_assets USING btree (episode_id);

CREATE INDEX ix_video_assets_episode_ready ON public.video_assets USING btree (episode_id, created_at DESC, id DESC) WHERE ((status)::text = 'READY'::text);

CREATE INDEX ix_video_assets_status ON public.video_assets USING btree (status);

CREATE INDEX ix_watch_history_user_recent ON public.watch_history USING btree (user_id, last_watched_at DESC, episode_id DESC);

CREATE UNIQUE INDEX one_current_title_image ON public.title_image_sets USING btree (title_id, kind) WHERE is_current;

CREATE UNIQUE INDEX ux_custom_lists_user_name ON public.custom_lists USING btree (user_id, lower((name)::text));

CREATE UNIQUE INDEX ux_users_email_identity ON public.users USING btree (lower((email)::text));

CREATE UNIQUE INDEX ux_video_assets_episode_in_flight ON public.video_assets USING btree (episode_id) WHERE ((status)::text = ANY ((ARRAY['UPLOADED'::character varying, 'QUEUED'::character varying, 'PROCESSING'::character varying])::text[]));

CREATE UNIQUE INDEX ux_video_assets_hls_master ON public.video_assets USING btree (hls_bucket, hls_master_object_key) WHERE (hls_master_object_key IS NOT NULL);

CREATE TRIGGER asset_transition BEFORE UPDATE ON public.video_assets FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE TRIGGER episode_published AFTER UPDATE OF status ON public.episodes FOR EACH ROW WHEN ((((new.status)::text = 'PUBLISHED'::text) AND ((old.status)::text <> (new.status)::text) AND (new.first_playable_at IS NULL))) EXECUTE FUNCTION public.record_first_playable();

CREATE CONSTRAINT TRIGGER frame_completeness AFTER INSERT OR DELETE OR UPDATE ON public.asset_frame_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE CONSTRAINT TRIGGER frame_selection AFTER INSERT OR UPDATE ON public.asset_frame_sets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE TRIGGER job_ready AFTER UPDATE OF status ON public.encoding_jobs FOR EACH ROW WHEN ((((new.status)::text = 'READY'::text) AND ((old.status)::text = 'PROCESSING'::text))) EXECUTE FUNCTION public.record_first_playable();

CREATE TRIGGER job_transition BEFORE UPDATE ON public.encoding_jobs FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE TRIGGER remember_frame BEFORE INSERT ON public.asset_frame_sets FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();

CREATE TRIGGER remember_title_image BEFORE INSERT ON public.title_image_sets FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();

CREATE CONSTRAINT TRIGGER title_completeness AFTER INSERT OR DELETE OR UPDATE ON public.title_image_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE TRIGGER title_published AFTER UPDATE OF status ON public.titles FOR EACH ROW WHEN ((((new.status)::text = 'PUBLISHED'::text) AND ((old.status)::text <> (new.status)::text))) EXECUTE FUNCTION public.record_first_playable();

CREATE CONSTRAINT TRIGGER title_selection AFTER INSERT OR UPDATE ON public.title_image_sets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

ALTER TABLE ONLY public.asset_frame_sets
    ADD CONSTRAINT asset_frame_sets_video_asset_id_attempt_fkey FOREIGN KEY (video_asset_id, attempt) REFERENCES public.encoding_jobs(video_asset_id, attempt);

ALTER TABLE ONLY public.asset_frame_variants
    ADD CONSTRAINT asset_frame_variants_version_video_asset_id_attempt_fkey FOREIGN KEY (version, video_asset_id, attempt) REFERENCES public.asset_frame_sets(version, video_asset_id, attempt);

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.continue_watching_hidden
    ADD CONSTRAINT continue_watching_hidden_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.continue_watching_hidden
    ADD CONSTRAINT continue_watching_hidden_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.custom_list_items
    ADD CONSTRAINT custom_list_items_list_id_fkey FOREIGN KEY (list_id) REFERENCES public.custom_lists(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.custom_list_items
    ADD CONSTRAINT custom_list_items_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.custom_lists
    ADD CONSTRAINT custom_lists_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.disk_ledger_holders
    ADD CONSTRAINT disk_ledger_holders_domain_fkey FOREIGN KEY (domain) REFERENCES public.disk_domains(name);

ALTER TABLE ONLY public.disk_reservations
    ADD CONSTRAINT disk_reservations_domain_fkey FOREIGN KEY (domain) REFERENCES public.disk_domains(name);

ALTER TABLE ONLY public.encoding_jobs
    ADD CONSTRAINT encoding_jobs_video_asset_id_fkey FOREIGN KEY (video_asset_id) REFERENCES public.video_assets(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT episodes_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.library_entries
    ADD CONSTRAINT library_entries_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.library_entries
    ADD CONSTRAINT library_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.playback_progress
    ADD CONSTRAINT playback_progress_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.playback_progress
    ADD CONSTRAINT playback_progress_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.progress_generations
    ADD CONSTRAINT progress_generations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ratings
    ADD CONSTRAINT ratings_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ratings
    ADD CONSTRAINT ratings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.refresh_tokens
    ADD CONSTRAINT refresh_tokens_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.auth_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.refresh_tokens
    ADD CONSTRAINT refresh_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_aliases
    ADD CONSTRAINT title_aliases_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_credits
    ADD CONSTRAINT title_credits_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.people(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.title_credits
    ADD CONSTRAINT title_credits_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_genres
    ADD CONSTRAINT title_genres_genre_id_fkey FOREIGN KEY (genre_id) REFERENCES public.genres(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.title_genres
    ADD CONSTRAINT title_genres_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_image_sets
    ADD CONSTRAINT title_image_sets_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id);

ALTER TABLE ONLY public.title_image_variants
    ADD CONSTRAINT title_image_variants_version_title_id_kind_fkey FOREIGN KEY (version, title_id, kind) REFERENCES public.title_image_sets(version, title_id, kind);

ALTER TABLE ONLY public.title_search_documents
    ADD CONSTRAINT title_search_documents_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_search_names
    ADD CONSTRAINT title_search_names_alias_id_fkey FOREIGN KEY (alias_id) REFERENCES public.title_aliases(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_search_names
    ADD CONSTRAINT title_search_names_franchise_id_fkey FOREIGN KEY (franchise_id) REFERENCES public.franchises(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.title_search_names
    ADD CONSTRAINT title_search_names_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.titles
    ADD CONSTRAINT titles_franchise_id_fkey FOREIGN KEY (franchise_id) REFERENCES public.franchises(id);

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.roles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT video_assets_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
