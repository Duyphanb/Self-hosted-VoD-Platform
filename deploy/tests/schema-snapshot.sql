CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

CREATE FUNCTION public.artwork_step(action text, owner_id uuid, job uuid, expected bigint, token uuid, payload jsonb) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    current_job public.image_jobs%ROWTYPE;
    promotion public.image_promotions%ROWTYPE;
    title_state text;
    chosen text[];
    variants jsonb;
    now_at timestamptz;
BEGIN
    PERFORM FROM public.disk_ledger_holders WHERE role='WORKER' AND incarnation=owner_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale worker' USING ERRCODE='P0190'; END IF;

    IF action='next' THEN
        SELECT * INTO current_job FROM public.image_jobs
        WHERE state='QUEUED' AND (retry_after IS NULL OR retry_after <= clock_timestamp())
        ORDER BY queued_at,id LIMIT 1;
    ELSIF action='recover' THEN
        SELECT * INTO current_job FROM public.image_jobs
        WHERE NOT EXISTS (SELECT FROM public.disk_reservations r WHERE r.id IN (image_jobs.sandbox_reservation_id,image_jobs.upload_reservation_id))
          AND (state='PROCESSING' OR (cleanup_pending AND worker_incarnation IS NOT NULL
              AND (retry_after IS NULL OR retry_after <= clock_timestamp())))
        ORDER BY created_at,id LIMIT 1 FOR UPDATE;
    ELSE
        IF action='finish' THEN
            SELECT t.status INTO title_state FROM public.titles t
            WHERE t.id=(SELECT title_id FROM public.image_jobs WHERE id=job) FOR UPDATE;
        END IF;
        SELECT * INTO current_job FROM public.image_jobs WHERE id=job FOR UPDATE;
    END IF;
    IF current_job.id IS NULL THEN RETURN NULL; END IF;

    IF action='short' THEN
        IF current_job.state <> 'QUEUED' OR current_job.fence IS DISTINCT FROM expected
           OR EXISTS (SELECT FROM public.disk_reservations WHERE kind='SANDBOX_JOB' AND subject_id=job)
        THEN RETURN NULL; END IF;
        UPDATE public.image_jobs SET state='FAILED',failure_code='INSUFFICIENT_DISK',
            worker_incarnation=owner_id,cleanup_pending=true WHERE id=job;
        RETURN 'true'::jsonb;
    END IF;
    IF action='claim' THEN
        IF current_job.state='PROCESSING' AND current_job.worker_incarnation=owner_id
           AND current_job.sandbox_reservation_id=token THEN
            RETURN jsonb_build_object('fence',current_job.fence);
        END IF;
        IF current_job.state<>'QUEUED' OR current_job.fence<>expected OR NOT EXISTS (
            SELECT FROM public.disk_reservations WHERE id=token AND kind='SANDBOX_JOB'
              AND holder_role='WORKER' AND holder_incarnation=owner_id AND subject_id=job
              AND reserved_bytes >= current_job.byte_length +
                  CASE current_job.kind WHEN 'poster' THEN 266240 ELSE 1095680 END)
        THEN RETURN NULL; END IF;
        UPDATE public.image_jobs SET state='PROCESSING',worker_incarnation=owner_id,
            sandbox_reservation_id=token,fence=fence+1,retry_after=NULL WHERE id=job;
        RETURN jsonb_build_object('fence',current_job.fence+1);
    END IF;

    IF action='recover' AND current_job.state='PROCESSING' THEN
        -- The serial poller calls recover only when it owns no live turn.
        IF current_job.exchange_id IS NULL AND current_job.retry_count=0 THEN
            UPDATE public.image_jobs SET state='QUEUED',retry_count=1,retry_after=clock_timestamp()+interval '5 seconds',
                worker_incarnation=NULL,sandbox_reservation_id=NULL WHERE id=current_job.id;
            RETURN NULL;
        END IF;
        UPDATE public.image_jobs SET state='FAILED',failure_code='IMAGE_PROCESSING_INTERRUPTED',cleanup_pending=true
            WHERE id=current_job.id RETURNING * INTO current_job;
    END IF;
    IF action IN ('next','recover','status') THEN
        SELECT * INTO promotion FROM public.image_promotions WHERE job_id=current_job.id;
        RETURN jsonb_build_object('id',current_job.id,'title',current_job.title_id,'kind',current_job.kind,
            'state',current_job.state,'type',current_job.media_type,'length',current_job.byte_length,
            'sha256',encode(current_job.sha256,'hex'),'fence',current_job.fence,'version',promotion.version,
            'manifest',promotion.manifest,'cleanup',current_job.cleanup_pending);
    END IF;
    IF current_job.fence IS DISTINCT FROM expected THEN RETURN NULL; END IF;
    IF action IN ('clean','defer') AND current_job.cleanup_pending AND current_job.worker_incarnation IS NOT NULL THEN
        UPDATE public.image_jobs SET cleanup_pending=(action='defer'),
            retry_after=CASE WHEN action='defer' THEN clock_timestamp()+interval '30 seconds' END WHERE id=job;
        RETURN 'true'::jsonb;
    END IF;
    IF current_job.state<>'PROCESSING' OR current_job.worker_incarnation IS DISTINCT FROM owner_id
        OR NOT EXISTS (SELECT FROM public.disk_reservations WHERE id=current_job.sandbox_reservation_id
                       AND kind='SANDBOX_JOB' AND subject_id=job AND holder_incarnation=owner_id)
    THEN RETURN NULL; END IF;
    IF action='dispatch' AND current_job.exchange_id IS NULL AND token IS NOT NULL THEN
        UPDATE public.image_jobs SET exchange_id=token WHERE id=job;
        RETURN 'true'::jsonb;
    END IF;
    IF action='reject' THEN
        UPDATE public.image_jobs SET state='FAILED',failure_code='IMAGE_REJECTED',cleanup_pending=true WHERE id=job;
        RETURN 'true'::jsonb;
    END IF;
    IF current_job.exchange_id IS NULL THEN RETURN NULL; END IF;
    IF action='prepare' THEN
        variants := payload->'variants';
        IF (jsonb_typeof(variants)='array' AND jsonb_array_length(variants) BETWEEN 1 AND 5
            AND octet_length(payload::text) <= 16384) IS NOT TRUE THEN RETURN NULL; END IF;
        SELECT array_agg(item->>'id') INTO chosen FROM jsonb_array_elements(variants) item;
        IF array_position(chosen,NULL) IS NOT NULL OR cardinality(chosen) <>
            (SELECT count(DISTINCT value) FROM unnest(chosen) value)
            OR NOT (CASE current_job.kind WHEN 'poster' THEN
                'p192'=ANY(chosen) AND chosen <@ ARRAY['p192','p384','p576']
                ELSE 'w320'=ANY(chosen) AND chosen <@ ARRAY['w320','w640','w960','w1440','w1920'] END)
        THEN RETURN NULL; END IF;
        IF EXISTS (SELECT FROM public.image_version_history WHERE version=token) THEN RETURN NULL; END IF;
        INSERT INTO public.image_promotions(job_id,version,fence,manifest) VALUES(job,token,expected,payload);
        RETURN 'true'::jsonb;
    END IF;
    IF action<>'finish' OR title_state IS NULL THEN RETURN NULL; END IF;
    IF title_state='ARCHIVED' THEN
        UPDATE public.image_jobs SET state='FAILED',failure_code='TITLE_ARCHIVED',cleanup_pending=true WHERE id=job;
        RETURN 'false'::jsonb;
    END IF;
    SELECT * INTO STRICT promotion FROM public.image_promotions WHERE job_id=job AND version=token AND fence=expected;
    variants := promotion.manifest->'variants';
    IF (jsonb_typeof(variants)='array' AND jsonb_array_length(variants) BETWEEN 1 AND 5) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid artwork manifest' USING ERRCODE='23514';
    END IF;
    SELECT array_agg(item->>'id') INTO chosen FROM jsonb_array_elements(variants) item;
    now_at := clock_timestamp();
    UPDATE public.title_image_sets SET is_current=false,superseded_at=now_at
        WHERE title_id=current_job.title_id AND kind=current_job.kind AND is_current;
    INSERT INTO public.title_image_sets(version,title_id,kind,is_current,published_at,selected)
        VALUES(token,current_job.title_id,current_job.kind,true,now_at,chosen);
    INSERT INTO public.title_image_sources(version,title_id,kind,job_id,byte_length,sha256,media_type,
                                           width,height,orientation,crop_width,crop_height)
        VALUES(token,current_job.title_id,current_job.kind,job,current_job.byte_length,current_job.sha256,
               current_job.media_type,(promotion.manifest->>'width')::integer,(promotion.manifest->>'height')::integer,
               (promotion.manifest->>'orientation')::integer,(promotion.manifest->>'cropWidth')::integer,
               (promotion.manifest->>'cropHeight')::integer);
    INSERT INTO public.title_image_variants(version,title_id,kind,variant,width,height,byte_length,sha256)
        SELECT token,current_job.title_id,current_job.kind,item->>'id',(item->>'width')::integer,
               (item->>'height')::integer,(item->>'length')::integer,decode(item->>'sha256','hex')
        FROM jsonb_array_elements(variants) item;
    SET CONSTRAINTS public.title_selection, public.title_completeness IMMEDIATE;
    UPDATE public.image_jobs SET state='SUCCEEDED',cleanup_pending=true WHERE id=job;
    RETURN 'true'::jsonb;
END
$$;

CREATE FUNCTION public.check_assigned_timeline() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.current_episode_assets c JOIN public.video_assets a ON a.id = c.asset_id
        WHERE c.episode_id = NEW.episode_id AND c.asset_id = NEW.id AND a.timeline_id = NEW.timeline_id
    ) THEN
        RAISE EXCEPTION 'Timeline changed without activation' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;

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

CREATE FUNCTION public.check_subtitle_root() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    IF TG_TABLE_NAME = 'subtitle_rights_roots' THEN
        IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
            OR (OLD.id, OLD.episode_id) IS DISTINCT FROM (NEW.id, NEW.episode_id) THEN
            RAISE EXCEPTION 'Subtitle rights withdrawal is final' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND (NEW.rights_root_id, NEW.asset_id, NEW.id) IS DISTINCT FROM
            (OLD.rights_root_id, OLD.asset_id, OLD.id) THEN
        RAISE EXCEPTION 'Replacement requires a new track' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM public.subtitle_rights_roots r
    JOIN public.video_assets a ON a.episode_id = r.episode_id
    WHERE a.id = NEW.asset_id AND r.id = NEW.rights_root_id AND r.revoked_at IS NULL
    FOR SHARE OF r;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing, withdrawn or unrelated subtitle rights' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.check_vietsub_release() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    parent uuid;
    child uuid;
    activation boolean := false;
BEGIN
    IF TG_TABLE_NAME = 'titles' THEN
        IF TG_OP = 'UPDATE' AND OLD.status = NEW.status AND OLD.content_type = NEW.content_type THEN
            RETURN NULL;
        END IF;
        parent := NEW.id;
        -- In a private conversion the one published episode is structural. Check the
        -- final shape after both writes, including any hidden or archived siblings.
        IF TG_OP = 'UPDATE' AND OLD.content_type <> 'MOVIE' AND NEW.content_type = 'MOVIE'
           AND (OLD.status <> 'DRAFT' OR NEW.status <> 'DRAFT' OR NOT EXISTS (
                SELECT FROM public.titles t JOIN public.episodes e ON e.title_id = t.id
                WHERE t.id = parent AND t.content_type = 'MOVIE' AND t.status = 'DRAFT'
                  AND t.expected_episode_count IS NULL
                GROUP BY t.id HAVING count(*) = 1 AND bool_and(e.ordinal = 1 AND e.status = 'PUBLISHED')
           )) THEN
            RAISE EXCEPTION 'Invalid private movie conversion' USING ERRCODE = '23514';
        END IF;
    ELSE
        activation := TG_OP = 'UPDATE' AND NEW.active_video_asset_id IS DISTINCT FROM OLD.active_video_asset_id;
        IF NOT activation AND TG_OP = 'UPDATE' AND OLD.status = NEW.status AND OLD.title_id = NEW.title_id THEN
            RETURN NULL;
        END IF;
        parent := NEW.title_id;
        child := NEW.id;
    END IF;
    PERFORM 1 FROM public.episodes
        WHERE title_id = parent AND (child IS NULL OR id = child) ORDER BY id FOR NO KEY UPDATE;
    IF EXISTS (
        SELECT FROM public.titles t JOIN public.episodes e ON e.title_id = t.id
        LEFT JOIN public.released_episode_assets a ON a.episode_id = e.id
        WHERE t.id = parent AND (child IS NULL OR e.id = child) AND a.asset_id IS NULL
          AND ((t.status = 'PUBLISHED' AND e.status = 'PUBLISHED')
            OR (activation AND (e.activation_generation = 1
                OR CASE WHEN t.content_type = 'MOVIE' THEN t.status ELSE e.status END <> 'DRAFT')))
    ) THEN
        RAISE EXCEPTION 'VIETSUB_REQUIRED' USING ERRCODE = 'P0247';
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

CREATE FUNCTION public.disk_release_sandbox(p_owner uuid, rid uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
    PERFORM public.disk_fence('WORKER', p_owner);
    DELETE FROM public.disk_reservations WHERE id = rid AND domain = 'media' AND kind = 'SANDBOX_JOB'
        AND holder_role = 'WORKER' AND holder_incarnation = p_owner;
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

CREATE FUNCTION public.disk_reserve_sandbox(p_owner uuid, rid uuid, job uuid, desired bigint, usable bigint) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
    holder public.disk_ledger_holders%ROWTYPE;
    existing public.disk_reservations%ROWTYPE;
    owed numeric;
BEGIN
    PERFORM public.disk_fence('WORKER', p_owner);
    IF rid IS NULL OR job IS NULL OR desired IS NULL OR desired <= 0 THEN
        RAISE EXCEPTION 'Invalid sandbox reservation' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO existing FROM public.disk_reservations WHERE id = rid;
    IF FOUND THEN
        IF existing.domain = 'media' AND existing.kind = 'SANDBOX_JOB'
            AND existing.holder_role = 'WORKER' AND existing.holder_incarnation = p_owner
            AND existing.subject_id = job AND existing.reserved_bytes = desired THEN
            RETURN 'GRANTED';
        END IF;
        RAISE EXCEPTION 'Conflicting sandbox reservation' USING ERRCODE = '23505';
    END IF;

    IF (SELECT mode FROM public.disk_domains WHERE name = 'media') = 'PAUSED' THEN
        RETURN 'PAUSED';
    END IF;
    IF EXISTS (SELECT FROM public.disk_ledger_holders WHERE domain = 'media' AND admission_hold) THEN
        RETURN 'SHORT';
    END IF;
    SELECT * INTO STRICT holder FROM public.disk_ledger_holders WHERE role = 'WORKER' AND incarnation = p_owner;
    IF EXISTS (SELECT FROM public.disk_ledger_holders WHERE domain = 'media'
               AND (filesystem_bytes <> holder.filesystem_bytes OR headroom_bytes <> holder.headroom_bytes)) THEN
        RETURN 'MISMATCH';
    END IF;
    SELECT coalesce(sum(reserved_bytes - materialized_bytes), 0) INTO owed
        FROM public.disk_reservations WHERE domain = 'media';
    IF usable IS NULL OR usable::numeric - holder.headroom_bytes - owed < desired THEN
        RETURN 'SHORT';
    END IF;

    INSERT INTO public.disk_reservations (id, domain, kind, holder_role, holder_incarnation, subject_id,
        reserved_bytes, created_at, updated_at)
    VALUES (rid, 'media', 'SANDBOX_JOB', 'WORKER', p_owner, job, desired, now(), now());
    RETURN 'GRANTED';
END
$$;

CREATE FUNCTION public.encoding_acquire(jid uuid, aid uuid, n integer, owner_id uuid, token uuid, refused boolean) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    gate public.encoding_queue_control;
    current_job public.encoding_jobs;
    asset_status text;
BEGIN
    PERFORM FROM public.disk_domains WHERE name='media' FOR UPDATE;
    SELECT * INTO STRICT gate FROM public.encoding_queue_control WHERE singleton FOR UPDATE;
    SELECT status INTO asset_status FROM public.video_assets WHERE id=aid FOR UPDATE;
    SELECT * INTO current_job FROM public.encoding_jobs WHERE id=jid AND video_asset_id=aid AND attempt=n FOR UPDATE;
    IF NOT FOUND THEN RETURN 'INVALID'; END IF;
    IF current_job.status='PROCESSING' AND asset_status='PROCESSING' THEN
        IF current_job.claim_id=token AND current_job.worker_incarnation=owner_id THEN
            IF EXISTS (SELECT FROM public.disk_ledger_holders
                       WHERE role='WORKER' AND incarnation=owner_id AND domain='media')
               AND EXISTS (SELECT FROM public.disk_reservations WHERE holder_incarnation=owner_id
                           AND subject_id=jid AND kind='ENCODE_JOB' AND holder_role='WORKER')
            THEN RETURN 'ACQUIRED'; END IF;
            RETURN 'UNRESOLVED';
        END IF;
        RETURN 'STALE';
    END IF;
    IF current_job.status IN ('FAILED','READY','CANCELLED') THEN RETURN 'STALE'; END IF;
    IF current_job.status<>'QUEUED' OR asset_status<>'QUEUED' THEN RETURN 'UNRESOLVED'; END IF;
    IF gate.dispatch_job_id IS DISTINCT FROM jid THEN
        -- A displaced ticket must still be eligible for the relay, even after a late old confirmation.
        UPDATE public.encoding_jobs SET published_at=NULL WHERE id=jid AND published_at IS NOT NULL;
        RETURN 'STALE';
    END IF;
    IF gate.paused OR gate.disk_paused OR gate.backup_blocked
       OR EXISTS (SELECT FROM public.encoding_jobs WHERE status='PROCESSING')
       OR NOT EXISTS (SELECT FROM public.encoding_waiting WHERE id=jid AND rank=1) THEN
        UPDATE public.encoding_jobs SET published_at=NULL WHERE id=jid;
        UPDATE public.encoding_queue_control SET dispatch_job_id=NULL,dispatch_at=NULL WHERE singleton;
        RETURN 'STALE';
    END IF;
    IF token IS NULL OR NOT EXISTS (SELECT FROM public.disk_ledger_holders
            WHERE role='WORKER' AND incarnation=owner_id AND domain='media')
       OR (NOT refused AND NOT EXISTS (SELECT FROM public.disk_reservations
            WHERE subject_id=jid AND holder_incarnation=owner_id AND kind='ENCODE_JOB' AND holder_role='WORKER'))
    THEN RETURN 'UNRESOLVED'; END IF;
    UPDATE public.encoding_queue_control SET dispatch_job_id=NULL,dispatch_at=NULL WHERE singleton;
    UPDATE public.video_assets SET status=CASE WHEN refused THEN 'FAILED' ELSE 'PROCESSING' END,
        failure_reason=CASE WHEN refused THEN 'INSUFFICIENT_DISK' END,source_streams=NULL,
        updated_at=clock_timestamp() WHERE id=aid AND status='QUEUED';
    UPDATE public.encoding_jobs SET status=CASE WHEN refused THEN 'FAILED' ELSE 'PROCESSING' END,
        error_message=CASE WHEN refused THEN 'INSUFFICIENT_DISK' END,
        started_at=CASE WHEN NOT refused THEN clock_timestamp() END,
        finished_at=CASE WHEN refused THEN clock_timestamp() END,
        eligible_ms=eligible_ms+greatest(0,public.encoding_elapsed(gate,clock_timestamp())-eligible_since),
        eligible_since=NULL,claim_id=token,worker_incarnation=owner_id,heartbeat_at=clock_timestamp()
        WHERE id=jid AND status='QUEUED';
    RETURN CASE WHEN refused THEN 'STALE' ELSE 'ACQUIRED' END;
END $$;

CREATE FUNCTION public.encoding_age() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    tick bigint;
BEGIN
    IF TG_OP='UPDATE' AND NEW.status<>OLD.status THEN
        NEW.revision := OLD.revision+1;
    END IF;
    IF NEW.status='QUEUED' AND (TG_OP='INSERT' OR OLD.held<>NEW.held) THEN
        SELECT public.encoding_elapsed(c,clock_timestamp()) INTO STRICT tick
            FROM public.encoding_queue_control c WHERE singleton FOR SHARE;
        IF NEW.held THEN
            NEW.eligible_ms := NEW.eligible_ms+greatest(0,tick-NEW.eligible_since);
            NEW.eligible_since := NULL;
        ELSE
            NEW.eligible_since := tick;
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.encoding_cancel_stopped(jid uuid, aid uuid, n integer, owner_id uuid, token uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    PERFORM FROM public.video_assets WHERE id=aid AND status='PROCESSING' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN EXISTS (SELECT FROM public.encoding_jobs WHERE id=jid AND video_asset_id=aid
            AND attempt=n AND claim_id=token AND worker_incarnation=owner_id AND status='CANCELLED');
    END IF;
    -- The writer has stopped. Neither an HLS reference nor a published frame may be orphaned.
    IF EXISTS (SELECT FROM public.video_assets WHERE id=aid AND hls_master_object_key IS NOT NULL)
       OR EXISTS (SELECT FROM public.image_version_history WHERE job_id=jid AND published)
       OR EXISTS (SELECT FROM public.encoding_jobs WHERE video_asset_id=aid AND attempt>n)
    THEN RETURN false; END IF;
    PERFORM set_config('vod.encoding_claim',token::text,true);
    PERFORM set_config('vod.encoding_worker',owner_id::text,true);
    UPDATE public.encoding_jobs SET status='CANCELLED',finished_at=clock_timestamp(),reconciled_at=clock_timestamp()
        WHERE id=jid AND video_asset_id=aid AND attempt=n AND status='PROCESSING' AND claim_id=token
        AND worker_incarnation=owner_id AND stop_requested_at IS NOT NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public.video_assets SET status='CANCELLED',failure_reason=NULL,updated_at=clock_timestamp()
        WHERE id=aid AND status='PROCESSING';
    RETURN true;
END $$;

CREATE FUNCTION public.encoding_disk_gate() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    UPDATE public.encoding_queue_control SET disk_paused=(NEW.mode='PAUSED') WHERE singleton;
    RETURN NULL;
END $$;

CREATE FUNCTION public.encoding_dispatch(grace_ms bigint, aging integer) RETURNS TABLE(job_id uuid, asset_id uuid, attempt_no integer, generation bigint)
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    gate public.encoding_queue_control;
    winner public.encoding_waiting;
BEGIN
    SELECT * INTO STRICT gate FROM public.encoding_queue_control WHERE singleton FOR UPDATE;
    IF gate.aging_seconds<>aging THEN
        UPDATE public.encoding_queue_control SET aging_seconds=aging WHERE singleton;
    END IF;
    IF NOT (gate.paused OR gate.disk_paused OR gate.backup_blocked)
       AND NOT EXISTS (SELECT FROM public.encoding_jobs WHERE status='PROCESSING') THEN
        SELECT * INTO winner FROM public.encoding_waiting WHERE rank=1;
    END IF;
    IF gate.dispatch_job_id IS DISTINCT FROM winner.id THEN
        UPDATE public.encoding_jobs SET published_at=NULL WHERE id=gate.dispatch_job_id AND status='QUEUED';
    ELSIF winner.id IS NULL OR EXISTS (
        SELECT FROM public.encoding_jobs WHERE id=winner.id AND published_at IS NOT NULL
    ) OR gate.dispatch_at > clock_timestamp() - grace_ms * interval '1 millisecond' THEN
        RETURN;
    END IF;
    UPDATE public.encoding_queue_control
        SET dispatch_generation=dispatch_generation+1,dispatch_job_id=winner.id,
            dispatch_at=CASE WHEN winner.id IS NOT NULL THEN clock_timestamp() END
        WHERE singleton RETURNING dispatch_generation INTO generation;
    IF winner.id IS NOT NULL THEN
        job_id := winner.id;
        asset_id := winner.video_asset_id;
        attempt_no := winner.attempt;
        RETURN NEXT;
    END IF;
END $$;

CREATE TABLE public.encoding_queue_control (
    singleton boolean NOT NULL,
    paused boolean DEFAULT false NOT NULL,
    disk_paused boolean NOT NULL,
    backup_blocked boolean DEFAULT false NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    open_ms bigint DEFAULT 0 NOT NULL,
    changed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    aging_seconds integer DEFAULT 1800 NOT NULL,
    dispatch_job_id uuid,
    dispatch_generation bigint DEFAULT 0 NOT NULL,
    dispatch_at timestamp with time zone,
    CONSTRAINT encoding_queue_control_aging_seconds_check CHECK ((aging_seconds > 0)),
    CONSTRAINT encoding_queue_control_singleton_check CHECK (singleton)
);

CREATE FUNCTION public.encoding_elapsed(q public.encoding_queue_control, at_time timestamp with time zone) RETURNS bigint
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
    SELECT q.open_ms + CASE WHEN q.paused OR q.disk_paused OR q.backup_blocked THEN 0
        ELSE greatest(0, floor(extract(epoch FROM (at_time - q.changed_at)) * 1000)::bigint) END
$$;

CREATE FUNCTION public.encoding_failed_pair() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    aid uuid;
    latest public.encoding_jobs;
BEGIN
    IF TG_TABLE_NAME='video_assets' THEN
        aid := NEW.id;
    ELSE
        aid := NEW.video_asset_id;
    END IF;

    SELECT * INTO latest FROM public.encoding_jobs WHERE video_asset_id=aid ORDER BY attempt DESC LIMIT 1;
    IF NOT FOUND OR latest.status<>'FAILED' OR latest.stop_requested_at IS NOT NULL
       OR latest.claim_id IS NULL OR latest.worker_incarnation IS NULL
       OR latest.claim_id::text IS DISTINCT FROM current_setting('vod.encoding_claim',true)
       OR latest.worker_incarnation::text IS DISTINCT FROM current_setting('vod.encoding_worker',true)
       OR NOT EXISTS (SELECT FROM public.disk_ledger_holders WHERE role='WORKER' AND domain='media'
                       AND incarnation=latest.worker_incarnation)
       OR NOT EXISTS (SELECT FROM public.video_assets WHERE id=aid AND status='FAILED'
                       AND failure_reason IS NOT DISTINCT FROM latest.error_message)
    THEN RAISE EXCEPTION 'Unpaired or stale encoding failure' USING ERRCODE='P0394'; END IF;
    RETURN NULL;
END $$;

CREATE FUNCTION public.encoding_finish_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
    IF OLD.status='PROCESSING' AND OLD.claim_id IS NOT NULL AND NEW.status IN ('READY','FAILED','CANCELLED') THEN
        IF OLD.claim_id::text IS DISTINCT FROM current_setting('vod.encoding_claim',true)
           OR OLD.worker_incarnation::text IS DISTINCT FROM current_setting('vod.encoding_worker',true)
           OR NOT EXISTS (SELECT FROM public.disk_ledger_holders WHERE role='WORKER'
                           AND incarnation=OLD.worker_incarnation)
        THEN RAISE EXCEPTION 'Stale encoding claim' USING ERRCODE='P0394'; END IF;
        IF (OLD.stop_requested_at IS NOT NULL) <> (NEW.status='CANCELLED') THEN
            RAISE EXCEPTION 'Reconcile stop request' USING ERRCODE='P0395';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.encoding_gate_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.changed_at := greatest(OLD.changed_at,clock_timestamp());
    NEW.open_ms := public.encoding_elapsed(OLD,NEW.changed_at);
    NEW.revision := OLD.revision + 1;
    IF NEW.paused OR NEW.disk_paused OR NEW.backup_blocked THEN
        UPDATE public.encoding_jobs SET published_at=NULL WHERE id=OLD.dispatch_job_id AND status='QUEUED';
        NEW.dispatch_job_id := NULL;
        NEW.dispatch_at := NULL;
        NEW.dispatch_generation := OLD.dispatch_generation+1;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.encoding_heartbeat(jid uuid, aid uuid, n integer, owner_id uuid, token uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    stopping boolean;
BEGIN
    UPDATE public.encoding_jobs j SET heartbeat_at=clock_timestamp()
        WHERE j.id=jid AND j.video_asset_id=aid AND j.attempt=n AND j.status='PROCESSING'
        AND j.worker_incarnation=owner_id AND j.claim_id=token
        AND EXISTS (SELECT FROM public.disk_ledger_holders WHERE role='WORKER' AND incarnation=owner_id)
        AND EXISTS (SELECT FROM public.video_assets WHERE id=aid AND status='PROCESSING')
        RETURNING stop_requested_at IS NOT NULL INTO stopping;
    IF NOT FOUND THEN RETURN 'FENCED'; END IF;
    RETURN CASE WHEN stopping THEN 'STOPPING' ELSE 'RUNNING' END;
END $$;

CREATE FUNCTION public.encoding_ready_pair() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    aid uuid;
    latest public.encoding_jobs;
    whitespace constant text := U&'\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\1680'
        || U&'\2000\2001\2002\2003\2004\2005\2006\2008\2009\200A\2028\2029\205F\3000';
BEGIN
    IF TG_TABLE_NAME = 'video_assets' THEN
        aid := NEW.id;
    ELSE
        aid := NEW.video_asset_id;
    END IF;
    SELECT * INTO latest FROM public.encoding_jobs WHERE video_asset_id = aid ORDER BY attempt DESC LIMIT 1;
    IF NOT FOUND OR (TG_TABLE_NAME = 'encoding_jobs' AND latest.id <> NEW.id)
       OR latest.status <> 'READY' OR latest.attempt <= 0 OR latest.stop_requested_at IS NOT NULL
       OR latest.claim_id IS NULL OR latest.worker_incarnation IS NULL OR latest.finished_at IS NULL
       OR latest.error_message IS NOT NULL
       OR latest.claim_id::text IS DISTINCT FROM current_setting('vod.encoding_claim', true)
       OR latest.worker_incarnation::text IS DISTINCT FROM current_setting('vod.encoding_worker', true)
       OR NOT EXISTS (
           SELECT FROM public.disk_ledger_holders h JOIN public.disk_reservations r
               ON r.domain = h.domain AND r.holder_role = h.role AND r.holder_incarnation = h.incarnation
           WHERE h.role = 'WORKER' AND h.domain = 'media' AND h.incarnation = latest.worker_incarnation
             AND r.kind = 'ENCODE_JOB' AND r.subject_id = latest.id
       ) OR NOT EXISTS (
           SELECT FROM public.video_assets a WHERE a.id = aid AND a.status = 'READY'
             AND a.failure_reason IS NULL AND nullif(btrim(a.hls_bucket, whitespace), '') IS NOT NULL
             AND a.hls_master_object_key = 'video-assets/' || aid || '/attempt-' || latest.attempt || '/master.m3u8'
             AND a.duration_seconds > 0 AND a.width > 0 AND a.height > 0
             AND nullif(btrim(a.codec, whitespace), '') IS NOT NULL AND (a.bitrate IS NULL OR a.bitrate > 0)
       ) THEN
        RAISE EXCEPTION 'Unpaired or stale READY completion' USING ERRCODE = 'P0394';
    END IF;
    RETURN NULL;
END $$;

CREATE FUNCTION public.frame_discardable(job uuid, token uuid) RETURNS boolean
    LANGUAGE sql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
    SELECT EXISTS (
        SELECT FROM public.image_version_history v JOIN public.encoding_jobs j ON j.id = v.job_id
        WHERE v.version = token AND v.job_id = job AND NOT v.published AND j.status IN ('READY', 'FAILED', 'CANCELLED')
    )
$$;

CREATE FUNCTION public.guard_activation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    parent public.titles;
    private_target boolean;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.active_video_asset_id IS NOT NULL THEN
            RAISE EXCEPTION 'First activation must be explicit' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.active_video_asset_id IS NOT DISTINCT FROM NEW.active_video_asset_id THEN
        IF OLD.activation_generation <> NEW.activation_generation THEN
            RAISE EXCEPTION 'Generation without replacement' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.active_video_asset_id IS NULL OR NEW.activation_generation <> OLD.activation_generation + 1 THEN
        RAISE EXCEPTION 'Invalid activation transition' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO STRICT parent FROM public.titles WHERE id = NEW.title_id;
    private_target := CASE WHEN parent.content_type = 'MOVIE' THEN parent.status ELSE NEW.status END = 'DRAFT';
    IF OLD.active_video_asset_id IS NULL AND NOT private_target THEN
        RAISE EXCEPTION 'First activation requires a draft' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM public.video_assets WHERE id = NEW.active_video_asset_id AND episode_id = NEW.id
        AND status = 'READY' AND retired_at IS NULL AND timeline_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid active asset' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.guard_asset_assignment() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    active uuid;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.timeline_id IS NOT NULL OR NEW.retired_at IS NOT NULL THEN
            RAISE EXCEPTION 'Cannot insert an activated or retired asset' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW.id, NEW.episode_id) IS DISTINCT FROM (OLD.id, OLD.episode_id) THEN
        RAISE EXCEPTION 'Immutable asset identity' USING ERRCODE = '23514';
    END IF;
    IF (NEW.timeline_id, NEW.retired_at) IS NOT DISTINCT FROM (OLD.timeline_id, OLD.retired_at) THEN
        RETURN NEW;
    END IF;
    SELECT e.active_video_asset_id INTO STRICT active FROM public.episodes e
    WHERE e.id = OLD.episode_id FOR NO KEY UPDATE;
    IF active = OLD.id OR OLD.status <> 'READY' OR OLD.retired_at IS NOT NULL OR NEW.timeline_id IS NULL
       OR (NEW.retired_at IS NOT NULL AND NEW.timeline_id IS DISTINCT FROM OLD.timeline_id) THEN
        RAISE EXCEPTION 'Protected active, candidate or retired asset' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.guard_chapter_output() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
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

CREATE FUNCTION public.guard_encoding_transition() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
DECLARE
    api boolean := has_table_privilege(current_user, TG_RELID, 'INSERT');
BEGIN
    IF current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = TG_RELID)) THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'READY' THEN
            RAISE EXCEPTION 'Direct READY insert is forbidden' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status = 'READY' AND NEW.status <> 'READY' THEN
        RAISE EXCEPTION 'An encoded result cannot change state' USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'video_assets' THEN
        IF (OLD.status <> 'PROCESSING' OR NEW.status <> 'READY' OR api)
           AND (NEW.hls_bucket, NEW.hls_master_object_key, NEW.duration_seconds, NEW.width, NEW.height,
                NEW.codec, NEW.bitrate, NEW.source_streams)
               IS DISTINCT FROM
               (OLD.hls_bucket, OLD.hls_master_object_key, OLD.duration_seconds, OLD.width, OLD.height,
                OLD.codec, OLD.bitrate, OLD.source_streams) THEN
            RAISE EXCEPTION 'Media result outside completion' USING ERRCODE = '42501';
        END IF;
    ELSIF (NEW.id, NEW.video_asset_id, NEW.attempt, NEW.claim_id, NEW.worker_incarnation)
           IS DISTINCT FROM (OLD.id, OLD.video_asset_id, OLD.attempt, OLD.claim_id, OLD.worker_incarnation) THEN
        RAISE EXCEPTION 'Immutable encoding job binding' USING ERRCODE = '42501';
    END IF;
    IF api THEN
        IF NEW.status = 'READY' AND OLD.status <> 'READY' THEN
            RAISE EXCEPTION 'Only the worker can finish READY' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status <> 'PROCESSING' OR NEW.status NOT IN ('READY', 'FAILED') THEN
        RAISE EXCEPTION 'Invalid worker transition' USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'video_assets' AND NEW.status = 'FAILED' THEN
        NEW.source_streams := nullif(current_setting('vod.failed_source_streams', true), '')::jsonb;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION public.guard_marker_edit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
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

CREATE FUNCTION public.marker_snapshot_valid(value jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
    SELECT octet_length(value::text) <= 131072 AND jsonb_typeof(value) = 'object'
        AND CASE WHEN jsonb_typeof(value->'chapters') = 'array' THEN
            jsonb_array_length(value->'chapters') <= 200
            AND value - ARRAY['opening','ending','chapters'] = '{}'::jsonb
            AND (NOT value ? 'opening' OR jsonb_typeof(value->'opening') = 'object')
            AND (NOT value ? 'ending' OR jsonb_typeof(value->'ending') = 'object')
            ELSE false END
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

CREATE FUNCTION public.reconcile_subtitle_loss() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    target uuid;
    parent uuid;
    child uuid;
    film boolean;
    decision vietsub_history%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME='subtitle_tracks' THEN target := OLD.asset_id;
    ELSE SELECT asset_id INTO target FROM subtitle_tracks WHERE id=OLD.id;
    END IF;
    IF target IS NULL THEN RETURN NULL; END IF;
    SELECT e.title_id,e.id INTO parent,child FROM episodes e JOIN video_assets a ON a.episode_id=e.id
    WHERE a.id=target;
    SELECT content_type='MOVIE' INTO film FROM titles WHERE id=parent FOR UPDATE;
    PERFORM FROM episodes WHERE id=child FOR UPDATE;
    PERFORM FROM video_assets WHERE id=target FOR UPDATE;
    PERFORM FROM subtitle_sets WHERE asset_id=target FOR UPDATE;
    SELECT * INTO decision FROM vietsub_reviews WHERE asset_id=target;
    IF NOT FOUND OR decision.status<>'APPROVED' OR decision.mode<>'SIDECAR'
        OR EXISTS (SELECT FROM subtitle_integrity WHERE asset_id=target AND intact AND digests=decision.digests)
    THEN RETURN NULL; END IF;
    INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,reason,digests)
    VALUES(target,decision.revision+1,child,decision.attempt,decision.set_revision,'REVOKED',
           'PAYLOAD_INTEGRITY',decision.digests);
    IF EXISTS (SELECT FROM current_episode_assets WHERE asset_id=target) THEN
        IF film THEN UPDATE titles SET status='DRAFT',updated_at=now(),edit_version=edit_version+1 WHERE id=parent AND status='PUBLISHED';
        ELSE UPDATE episodes SET status='DRAFT',updated_at=now(),edit_version=edit_version+1 WHERE id=child AND status='PUBLISHED';
        END IF;
    END IF;
    RETURN NULL;
END $$;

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

CREATE VIEW public.admin_image_variants AS
 SELECT v.title_id AS owner_id,
    v.kind,
    v.version,
    v.variant,
    v.width,
    v.height,
    v.byte_length,
    v.sha256,
    v.object_key
   FROM (public.title_image_sets s
     JOIN public.title_image_variants v ON ((v.version = s.version)))
  WHERE s.is_current;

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
    edit_version bigint DEFAULT 0 NOT NULL,
    active_video_asset_id uuid,
    activation_generation bigint DEFAULT 0 NOT NULL,
    CONSTRAINT ck_episodes_first_playable CHECK ((((first_playable_at IS NULL) = (first_playable_kind IS NULL)) AND ((first_playable_kind)::text = ANY ((ARRAY['LAUNCH'::character varying, 'UPDATE'::character varying, 'LEGACY'::character varying])::text[])) AND ((first_playable_group_id IS NOT NULL) = (NOT ((first_playable_kind)::text IS DISTINCT FROM 'UPDATE'::text))))),
    CONSTRAINT episode_activation_generation CHECK ((((active_video_asset_id IS NULL) AND (activation_generation = 0)) OR ((active_video_asset_id IS NOT NULL) AND (activation_generation > 0)))),
    CONSTRAINT episodes_edit_version_check CHECK ((edit_version >= 0)),
    CONSTRAINT episodes_ordinal_check CHECK ((ordinal > 0)),
    CONSTRAINT episodes_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[])))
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
    timeline_id uuid,
    retired_at timestamp with time zone,
    hard_cleanup_required boolean DEFAULT false NOT NULL,
    chapter_candidates jsonb,
    CONSTRAINT asset_activation_status CHECK ((((status)::text = 'READY'::text) OR ((timeline_id IS NULL) AND (retired_at IS NULL) AND (NOT hard_cleanup_required)))),
    CONSTRAINT ck_video_assets_source_streams CHECK (((source_streams IS NULL) OR
CASE
    WHEN (jsonb_typeof(source_streams) = 'array'::text) THEN (jsonb_array_length(source_streams) <= 32)
    ELSE false
END)),
    CONSTRAINT video_assets_check CHECK (((chapter_candidates IS NULL) OR (((status)::text = 'READY'::text) AND (octet_length((chapter_candidates)::text) <= 131072) AND (jsonb_typeof(chapter_candidates) = 'object'::text) AND (chapter_candidates ?& ARRAY['status'::text, 'chapters'::text, 'jobId'::text, 'attempt'::text]) AND ((chapter_candidates ->> 'status'::text) IS NOT NULL) AND ((chapter_candidates ->> 'status'::text) = ANY (ARRAY['FOUND'::text, 'NONE'::text, 'UNAVAILABLE'::text, 'LIMIT'::text, 'TIMEOUT'::text, 'INVALID'::text, 'UNMAPPED'::text])) AND
CASE
    WHEN (jsonb_typeof((chapter_candidates -> 'chapters'::text)) = 'array'::text) THEN
    CASE
        WHEN ((chapter_candidates ->> 'status'::text) = 'FOUND'::text) THEN ((jsonb_array_length((chapter_candidates -> 'chapters'::text)) >= 1) AND (jsonb_array_length((chapter_candidates -> 'chapters'::text)) <= 200))
        ELSE (jsonb_array_length((chapter_candidates -> 'chapters'::text)) = 0)
    END
    ELSE false
END))),
    CONSTRAINT video_assets_status_check CHECK (((status)::text = ANY ((ARRAY['UPLOADED'::character varying, 'QUEUED'::character varying, 'PROCESSING'::character varying, 'READY'::character varying, 'FAILED'::character varying, 'CANCELLED'::character varying])::text[])))
);

CREATE VIEW public.current_episode_assets AS
 SELECT e.id AS episode_id,
    a.id AS asset_id,
    a.duration_seconds
   FROM (public.episodes e
     JOIN public.video_assets a ON (((a.id = e.active_video_asset_id) AND (a.episode_id = e.id))))
  WHERE (((a.status)::text = 'READY'::text) AND (a.timeline_id IS NOT NULL) AND (a.retired_at IS NULL));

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

CREATE TABLE public.editorial_collections (
    id uuid NOT NULL,
    name character varying(100) NOT NULL COLLATE pg_catalog."C",
    description character varying(500) NOT NULL,
    status character varying(20) NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid NOT NULL,
    updated_by uuid NOT NULL,
    CONSTRAINT editorial_collections_name_check CHECK ((((name)::text <> ''::text) AND ((name)::text = btrim((name)::text)))),
    CONSTRAINT editorial_collections_revision_check CHECK ((revision >= 0)),
    CONSTRAINT editorial_collections_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[])))
);

CREATE TABLE public.editorial_hero (
    title_id uuid NOT NULL,
    "position" smallint NOT NULL,
    CONSTRAINT editorial_hero_position_check CHECK ((("position" >= 1) AND ("position" <= 5)))
);

CREATE TABLE public.editorial_home (
    singleton boolean NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    default_consumed boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT editorial_home_revision_check CHECK ((revision >= 0)),
    CONSTRAINT editorial_home_singleton_check CHECK (singleton)
);

CREATE TABLE public.editorial_members (
    collection_id uuid NOT NULL,
    title_id uuid NOT NULL,
    "position" smallint NOT NULL,
    CONSTRAINT editorial_members_position_check CHECK ((("position" >= 1) AND ("position" <= 200)))
);

CREATE TABLE public.editorial_pins (
    collection_id uuid NOT NULL,
    "position" smallint NOT NULL,
    CONSTRAINT editorial_pins_position_check CHECK ((("position" >= 1) AND ("position" <= 3)))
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
    timeline_id uuid NOT NULL,
    CONSTRAINT playback_progress_current_seconds_check CHECK ((current_seconds >= 0)),
    CONSTRAINT playback_progress_duration_seconds_check CHECK ((duration_seconds >= 0))
);

CREATE VIEW public.effective_playback_progress AS
 SELECT p.user_id,
    p.episode_id,
        CASE
            WHEN (p.timeline_id = selected.timeline_id) THEN p.current_seconds
            ELSE 0
        END AS current_seconds,
    p.duration_seconds,
    p.finished,
    p.last_played_at,
    p.created_at,
    p.updated_at
   FROM ((public.playback_progress p
     JOIN public.episodes e ON ((e.id = p.episode_id)))
     LEFT JOIN public.video_assets selected ON ((selected.id = e.active_video_asset_id)));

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
    base_priority smallint DEFAULT 1 NOT NULL,
    held boolean DEFAULT false NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    eligible_ms bigint DEFAULT 0 NOT NULL,
    eligible_since bigint,
    claim_id uuid,
    worker_incarnation uuid,
    heartbeat_at timestamp with time zone,
    stop_requested_at timestamp with time zone,
    reconciled_at timestamp with time zone,
    CONSTRAINT encoding_jobs_attempt_check CHECK ((attempt >= 1)),
    CONSTRAINT encoding_jobs_base_priority_check CHECK (((base_priority >= 0) AND (base_priority <= 2))),
    CONSTRAINT encoding_jobs_eligible_ms_check CHECK ((eligible_ms >= 0)),
    CONSTRAINT encoding_jobs_revision_check CHECK ((revision >= 0)),
    CONSTRAINT encoding_jobs_status_check CHECK (((status)::text = ANY ((ARRAY['QUEUED'::character varying, 'PROCESSING'::character varying, 'READY'::character varying, 'FAILED'::character varying, 'CANCELLED'::character varying])::text[])))
);

CREATE VIEW public.encoding_waiting AS
 WITH tick AS MATERIALIZED (
         SELECT clock_timestamp() AS at_time
        ), wait AS (
         SELECT j.id,
            j.video_asset_id,
            j.attempt,
            j.queued_at,
            j.base_priority,
            j.held,
            c.aging_seconds,
            (j.eligible_ms +
                CASE
                    WHEN j.held THEN (0)::bigint
                    ELSE GREATEST((0)::bigint, (public.encoding_elapsed(c.*, tick.at_time) - j.eligible_since))
                END) AS waited
           FROM (((public.encoding_jobs j
             JOIN public.video_assets a ON ((j.video_asset_id = a.id)))
             CROSS JOIN public.encoding_queue_control c)
             CROSS JOIN tick)
          WHERE (((j.status)::text = 'QUEUED'::text) AND ((a.status)::text = 'QUEUED'::text) AND (NOT (EXISTS ( SELECT
                   FROM public.encoding_jobs n
                  WHERE ((n.video_asset_id = j.video_asset_id) AND (n.attempt > j.attempt))))))
        ), scores AS (
         SELECT wait.id,
            wait.video_asset_id,
            wait.attempt,
            wait.queued_at,
            wait.held,
            (wait.waited / 1000) AS eligible_seconds,
            (LEAST((2)::bigint, (wait.base_priority + ((wait.waited / 1000) / wait.aging_seconds))))::integer AS effective_priority
           FROM wait
        )
 SELECT id,
    video_asset_id,
    attempt,
    queued_at,
    held,
    eligible_seconds,
    effective_priority,
        CASE
            WHEN (NOT held) THEN row_number() OVER (ORDER BY held, effective_priority DESC, queued_at, id)
            ELSE NULL::bigint
        END AS rank
   FROM scores;

CREATE TABLE public.franchises (
    id uuid NOT NULL,
    name character varying(255) NOT NULL,
    slug character varying(255) NOT NULL,
    description text,
    poster_object_key character varying(512),
    status character varying(20) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    edit_version bigint DEFAULT 0 NOT NULL,
    title_order_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT franchises_edit_version_check CHECK ((edit_version >= 0)),
    CONSTRAINT franchises_status_check CHECK (((status)::text = ANY ((ARRAY['DRAFT'::character varying, 'PUBLISHED'::character varying, 'ARCHIVED'::character varying])::text[]))),
    CONSTRAINT franchises_title_order_version_check CHECK ((title_order_version >= 0))
);

CREATE TABLE public.genres (
    id uuid NOT NULL,
    name character varying(100) NOT NULL,
    slug character varying(120) NOT NULL,
    edit_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT genres_edit_version_check CHECK ((edit_version >= 0))
);

CREATE TABLE public.image_jobs (
    id uuid NOT NULL,
    request_key uuid NOT NULL,
    admin_id uuid NOT NULL,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    state text NOT NULL,
    staged_key text GENERATED ALWAYS AS ((('staging/title-images/'::text || (id)::text) || '/source'::text)) STORED,
    upload_reservation_id uuid NOT NULL,
    writer_incarnation uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    queued_at timestamp with time zone,
    byte_length integer,
    sha256 bytea,
    media_type text,
    failure_code text,
    cleanup_pending boolean DEFAULT false NOT NULL,
    worker_incarnation uuid,
    sandbox_reservation_id uuid,
    fence bigint DEFAULT 0 NOT NULL,
    exchange_id uuid,
    retry_count integer DEFAULT 0 NOT NULL,
    retry_after timestamp with time zone,
    CONSTRAINT image_jobs_byte_length_check CHECK (((byte_length >= 1) AND (byte_length <= 8388608))),
    CONSTRAINT image_jobs_check CHECK (((state = 'FAILED'::text) = (failure_code IS NOT NULL))),
    CONSTRAINT image_jobs_check1 CHECK (((NOT cleanup_pending) OR (state = ANY (ARRAY['FAILED'::text, 'SUCCEEDED'::text])))),
    CONSTRAINT image_jobs_check2 CHECK (((state = ANY (ARRAY['STAGING'::text, 'FAILED'::text])) OR ((byte_length IS NOT NULL) AND (sha256 IS NOT NULL) AND (media_type IS NOT NULL) AND (queued_at IS NOT NULL)))),
    CONSTRAINT image_jobs_check3 CHECK (((state <> 'PROCESSING'::text) OR ((worker_incarnation IS NOT NULL) AND (sandbox_reservation_id IS NOT NULL) AND (fence > 0)))),
    CONSTRAINT image_jobs_fence_check CHECK ((fence >= 0)),
    CONSTRAINT image_jobs_kind_check CHECK ((kind = ANY (ARRAY['poster'::text, 'backdrop'::text]))),
    CONSTRAINT image_jobs_media_type_check CHECK ((media_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text]))),
    CONSTRAINT image_jobs_retry_count_check CHECK (((retry_count >= 0) AND (retry_count <= 1))),
    CONSTRAINT image_jobs_sha256_check CHECK ((octet_length(sha256) = 32)),
    CONSTRAINT image_jobs_state_check CHECK ((state = ANY (ARRAY['STAGING'::text, 'QUEUED'::text, 'PROCESSING'::text, 'SUCCEEDED'::text, 'FAILED'::text])))
);

CREATE TABLE public.image_promotions (
    job_id uuid NOT NULL,
    version uuid NOT NULL,
    fence bigint NOT NULL,
    manifest jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT image_promotions_fence_check CHECK ((fence > 0))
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
    slug character varying(255) NOT NULL,
    edit_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT people_edit_version_check CHECK ((edit_version >= 0))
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

CREATE TABLE public.subtitle_payloads (
    id uuid NOT NULL,
    body bytea NOT NULL,
    byte_length integer GENERATED ALWAYS AS (length(body)) STORED,
    digest bytea GENERATED ALWAYS AS (sha256(body)) STORED
);

CREATE TABLE public.subtitle_tracks (
    id uuid NOT NULL,
    asset_id uuid NOT NULL,
    language text NOT NULL,
    label text NOT NULL,
    is_default boolean NOT NULL,
    forced boolean NOT NULL,
    source_format text NOT NULL,
    rights_note text NOT NULL,
    uploader uuid NOT NULL,
    uploaded_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    origin text DEFAULT 'OWN'::text NOT NULL,
    original_track uuid,
    end_ms bigint NOT NULL,
    byte_length integer NOT NULL,
    digest bytea NOT NULL,
    rights_root_id uuid NOT NULL,
    CONSTRAINT subtitle_tracks_byte_length_check CHECK (((byte_length >= 1) AND (byte_length <= 2097152))),
    CONSTRAINT subtitle_tracks_check CHECK ((NOT (forced AND is_default))),
    CONSTRAINT subtitle_tracks_check1 CHECK (((origin = 'CARRIED'::text) = (original_track IS NOT NULL))),
    CONSTRAINT subtitle_tracks_digest_check CHECK ((length(digest) = 32)),
    CONSTRAINT subtitle_tracks_end_ms_check CHECK (((end_ms >= 1) AND (end_ms <= 43200000))),
    CONSTRAINT subtitle_tracks_label_check CHECK (((length(label) >= 1) AND (length(label) <= 64))),
    CONSTRAINT subtitle_tracks_language_check CHECK ((language = 'vi'::text)),
    CONSTRAINT subtitle_tracks_origin_check CHECK ((origin = ANY (ARRAY['OWN'::text, 'CARRIED'::text]))),
    CONSTRAINT subtitle_tracks_rights_note_check CHECK (((length(rights_note) >= 1) AND (length(rights_note) <= 512))),
    CONSTRAINT subtitle_tracks_source_format_check CHECK ((source_format = ANY (ARRAY['SRT'::text, 'VTT'::text])))
);

CREATE VIEW public.subtitle_integrity AS
 SELECT t.asset_id,
    count(*) AS tracks,
    bool_or((NOT t.forced)) AS dialogue,
    bool_and((p.id IS NOT NULL)) AS intact,
    jsonb_object_agg(t.id, encode(t.digest, 'hex'::text)) AS digests
   FROM (public.subtitle_tracks t
     LEFT JOIN public.subtitle_payloads p ON ((p.id = t.id)))
  GROUP BY t.asset_id;

CREATE TABLE public.subtitle_rights_roots (
    id uuid NOT NULL,
    episode_id uuid NOT NULL,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    reason text,
    CONSTRAINT subtitle_rights_roots_check CHECK ((((revoked_at IS NULL) AND (revoked_by IS NULL) AND (reason IS NULL)) OR ((revoked_at IS NOT NULL) AND (revoked_by IS NOT NULL) AND (reason IS NOT NULL) AND (reason ~ '[^[:space:]]'::text))))
);

CREATE TABLE public.subtitle_sets (
    asset_id uuid NOT NULL,
    revision bigint NOT NULL,
    CONSTRAINT subtitle_sets_revision_check CHECK ((revision >= 0))
);

CREATE TABLE public.vietsub_history (
    asset_id uuid NOT NULL,
    revision bigint NOT NULL,
    episode_id uuid NOT NULL,
    attempt text NOT NULL,
    set_revision bigint NOT NULL,
    status text NOT NULL,
    mode text,
    evidence jsonb,
    reason text,
    digests jsonb NOT NULL,
    reviewer uuid,
    decided_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT vietsub_history_mode_check CHECK ((mode = ANY (ARRAY['HARD'::text, 'SIDECAR'::text]))),
    CONSTRAINT vietsub_history_revision_check CHECK ((revision > 0)),
    CONSTRAINT vietsub_history_set_revision_check CHECK ((set_revision >= 0)),
    CONSTRAINT vietsub_history_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'APPROVED'::text, 'REVOKED'::text]))),
    CONSTRAINT vietsub_system_revocation CHECK (((reviewer IS NOT NULL) OR ((status = 'REVOKED'::text) AND (NOT (reason IS DISTINCT FROM 'PAYLOAD_INTEGRITY'::text)))))
);

CREATE VIEW public.vietsub_reviews AS
 SELECT DISTINCT ON (asset_id) asset_id,
    revision,
    episode_id,
    attempt,
    set_revision,
    status,
    mode,
    evidence,
    reason,
    digests,
    reviewer,
    decided_at
   FROM public.vietsub_history
  ORDER BY asset_id, revision DESC;

CREATE VIEW public.released_episode_assets AS
 SELECT c.episode_id,
    c.asset_id,
    c.duration_seconds
   FROM (((((public.current_episode_assets c
     JOIN public.video_assets a ON ((a.id = c.asset_id)))
     JOIN public.vietsub_reviews r ON (((r.asset_id = a.id) AND (r.episode_id = c.episode_id))))
     JOIN public.subtitle_sets s ON (((s.asset_id = a.id) AND (s.revision = r.set_revision))))
     JOIN public.encoding_jobs j ON (((j.video_asset_id = a.id) AND ((j.attempt)::text = r.attempt) AND ((j.status)::text = 'READY'::text))))
     LEFT JOIN public.subtitle_integrity i ON ((i.asset_id = a.id)))
  WHERE ((r.status = 'APPROVED'::text) AND (NOT a.hard_cleanup_required) AND ((a.hls_master_object_key)::text = (((('video-assets/'::text || a.id) || '/attempt-'::text) || r.attempt) || '/master.m3u8'::text)) AND (NOT (EXISTS ( SELECT
           FROM public.encoding_jobs later
          WHERE ((later.video_asset_id = a.id) AND (later.attempt > j.attempt))))) AND (NOT (EXISTS ( SELECT
           FROM (public.subtitle_tracks tr
             JOIN public.subtitle_rights_roots root ON ((root.id = tr.rights_root_id)))
          WHERE ((tr.asset_id = a.id) AND ((root.revoked_at IS NOT NULL) OR (root.episode_id <> c.episode_id)))))) AND (r.digests = COALESCE(i.digests, '{}'::jsonb)) AND (((r.mode = 'HARD'::text) AND (i.asset_id IS NULL)) OR ((r.mode = 'SIDECAR'::text) AND i.dialogue AND i.intact)));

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

CREATE TABLE public.studio_editor_drafts (
    user_id uuid NOT NULL,
    slot character varying(128) NOT NULL,
    version bigint DEFAULT 0 NOT NULL,
    saved_at timestamp with time zone,
    payload jsonb,
    CONSTRAINT studio_editor_drafts_check CHECK (((payload IS NULL) = (saved_at IS NULL))),
    CONSTRAINT studio_editor_drafts_check1 CHECK (((payload IS NULL) OR ((version > 0) AND (jsonb_typeof(payload) = 'object'::text)))),
    CONSTRAINT studio_editor_drafts_slot_check CHECK (((slot)::text <> ''::text)),
    CONSTRAINT studio_editor_drafts_version_check CHECK ((version >= 0))
);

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

CREATE TABLE public.title_image_sources (
    version uuid NOT NULL,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    job_id uuid NOT NULL,
    byte_length integer NOT NULL,
    sha256 bytea NOT NULL,
    media_type text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    orientation integer NOT NULL,
    crop_width integer NOT NULL,
    crop_height integer NOT NULL,
    object_key text GENERATED ALWAYS AS ((((((('sources/title-images/'::text || (title_id)::text) || '/'::text) || kind) || '/'::text) || (version)::text) || '/source'::text)) STORED,
    CONSTRAINT title_image_sources_byte_length_check CHECK (((byte_length >= 1) AND (byte_length <= 8388608))),
    CONSTRAINT title_image_sources_check CHECK (((width * height) <= 12000000)),
    CONSTRAINT title_image_sources_check1 CHECK ((crop_width <=
CASE
    WHEN (orientation >= 5) THEN height
    ELSE width
END)),
    CONSTRAINT title_image_sources_check2 CHECK ((crop_height <=
CASE
    WHEN (orientation >= 5) THEN width
    ELSE height
END)),
    CONSTRAINT title_image_sources_check3 CHECK (
CASE kind
    WHEN 'poster'::text THEN (((crop_width * 3) = (crop_height * 2)) AND (crop_width >= 192))
    ELSE (((crop_width * 9) = (crop_height * 16)) AND (crop_width >= 320))
END),
    CONSTRAINT title_image_sources_crop_height_check CHECK ((crop_height > 0)),
    CONSTRAINT title_image_sources_crop_width_check CHECK ((crop_width > 0)),
    CONSTRAINT title_image_sources_height_check CHECK (((height >= 1) AND (height <= 4096))),
    CONSTRAINT title_image_sources_media_type_check CHECK ((media_type = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text]))),
    CONSTRAINT title_image_sources_orientation_check CHECK (((orientation >= 1) AND (orientation <= 8))),
    CONSTRAINT title_image_sources_sha256_check CHECK ((octet_length(sha256) = 32)),
    CONSTRAINT title_image_sources_width_check CHECK (((width >= 1) AND (width <= 4096)))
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
    edit_version bigint DEFAULT 0 NOT NULL,
    episode_order_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT ck_titles_content_type CHECK (((content_type)::text = ANY ((ARRAY['MOVIE'::character varying, 'TV_SEASON'::character varying, 'OVA'::character varying, 'ONA'::character varying, 'SPECIAL'::character varying])::text[]))),
    CONSTRAINT ck_titles_expected_episode_count CHECK (((expected_episode_count IS NULL) OR (((content_type)::text <> 'MOVIE'::text) AND (expected_episode_count > 0)))),
    CONSTRAINT ck_titles_first_playable CHECK ((((first_playable_at IS NULL) = (first_playable_source IS NULL)) AND ((first_playable_source)::text = ANY ((ARRAY['LIVE'::character varying, 'LEGACY'::character varying])::text[])))),
    CONSTRAINT ck_titles_franchise_membership CHECK ((((franchise_id IS NULL) AND (franchise_order IS NULL)) OR ((franchise_id IS NOT NULL) AND (franchise_order IS NOT NULL) AND (franchise_order > 0)))),
    CONSTRAINT ck_titles_franchise_role CHECK (((franchise_role IS NULL) OR ((franchise_id IS NOT NULL) AND ((franchise_role)::text = ANY ((ARRAY['MAIN'::character varying, 'SIDE_STORY'::character varying, 'SPIN_OFF'::character varying, 'SPECIAL'::character varying, 'RECAP'::character varying, 'ALTERNATIVE'::character varying])::text[]))))),
    CONSTRAINT titles_edit_version_check CHECK ((edit_version >= 0)),
    CONSTRAINT titles_episode_order_version_check CHECK ((episode_order_version >= 0)),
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

CREATE TABLE public.video_admissions (
    reservation_id uuid NOT NULL,
    episode_id uuid NOT NULL
);

CREATE TABLE public.video_marker_sets (
    asset_id uuid NOT NULL,
    attempt integer NOT NULL,
    revision bigint NOT NULL,
    confirmed_revision bigint NOT NULL,
    draft jsonb,
    own jsonb,
    carried jsonb,
    source_asset_id uuid,
    source_attempt integer,
    source_revision bigint,
    CONSTRAINT video_marker_sets_attempt_check CHECK ((attempt > 0)),
    CONSTRAINT video_marker_sets_carried_check CHECK (public.marker_snapshot_valid(carried)),
    CONSTRAINT video_marker_sets_check CHECK (((confirmed_revision >= 0) AND (confirmed_revision <= revision))),
    CONSTRAINT video_marker_sets_check1 CHECK (((confirmed_revision > 0) OR ((own IS NULL) AND (carried IS NULL)))),
    CONSTRAINT video_marker_sets_check2 CHECK ((((carried IS NULL) AND (source_asset_id IS NULL) AND (source_attempt IS NULL) AND (source_revision IS NULL)) OR ((carried IS NOT NULL) AND (source_asset_id IS NOT NULL) AND (source_asset_id <> asset_id) AND (source_attempt IS NOT NULL) AND (source_attempt > 0) AND (source_revision IS NOT NULL) AND (source_revision > 0)))),
    CONSTRAINT video_marker_sets_draft_check CHECK (public.marker_snapshot_valid(draft)),
    CONSTRAINT video_marker_sets_own_check CHECK (public.marker_snapshot_valid(own)),
    CONSTRAINT video_marker_sets_revision_check CHECK ((revision > 0))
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
     JOIN public.released_episode_assets c ON ((c.episode_id = e.id)))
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

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT asset_episode_identity UNIQUE (episode_id, id);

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

ALTER TABLE ONLY public.editorial_collections
    ADD CONSTRAINT editorial_collections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.editorial_hero
    ADD CONSTRAINT editorial_hero_pkey PRIMARY KEY (title_id);

ALTER TABLE ONLY public.editorial_hero
    ADD CONSTRAINT editorial_hero_position_key UNIQUE ("position");

ALTER TABLE ONLY public.editorial_home
    ADD CONSTRAINT editorial_home_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.editorial_members
    ADD CONSTRAINT editorial_members_collection_id_position_key UNIQUE (collection_id, "position");

ALTER TABLE ONLY public.editorial_members
    ADD CONSTRAINT editorial_members_pkey PRIMARY KEY (collection_id, title_id);

ALTER TABLE ONLY public.editorial_pins
    ADD CONSTRAINT editorial_pins_pkey PRIMARY KEY (collection_id);

ALTER TABLE ONLY public.editorial_pins
    ADD CONSTRAINT editorial_pins_position_key UNIQUE ("position");

ALTER TABLE ONLY public.encoding_jobs
    ADD CONSTRAINT encoding_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.encoding_queue_control
    ADD CONSTRAINT encoding_queue_control_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT episodes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.franchises
    ADD CONSTRAINT franchises_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.genres
    ADD CONSTRAINT genres_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_exchange_id_key UNIQUE (exchange_id);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_request_key_key UNIQUE (request_key);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_staged_key_key UNIQUE (staged_key);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_upload_reservation_id_key UNIQUE (upload_reservation_id);

ALTER TABLE ONLY public.image_promotions
    ADD CONSTRAINT image_promotions_pkey PRIMARY KEY (job_id);

ALTER TABLE ONLY public.image_promotions
    ADD CONSTRAINT image_promotions_version_key UNIQUE (version);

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

ALTER TABLE ONLY public.studio_editor_drafts
    ADD CONSTRAINT studio_editor_drafts_pkey PRIMARY KEY (user_id, slot);

ALTER TABLE ONLY public.subtitle_payloads
    ADD CONSTRAINT subtitle_payloads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.subtitle_rights_roots
    ADD CONSTRAINT subtitle_rights_roots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.subtitle_sets
    ADD CONSTRAINT subtitle_sets_pkey PRIMARY KEY (asset_id);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_asset_id_language_forced_key UNIQUE (asset_id, language, forced);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_id_byte_length_digest_key UNIQUE (id, byte_length, digest);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_pkey PRIMARY KEY (id);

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

ALTER TABLE ONLY public.title_image_sources
    ADD CONSTRAINT title_image_sources_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY public.title_image_sources
    ADD CONSTRAINT title_image_sources_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY public.title_image_sources
    ADD CONSTRAINT title_image_sources_pkey PRIMARY KEY (version);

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

ALTER TABLE ONLY public.video_admissions
    ADD CONSTRAINT video_admissions_pkey PRIMARY KEY (reservation_id);

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT video_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.video_marker_sets
    ADD CONSTRAINT video_marker_sets_pkey PRIMARY KEY (asset_id);

ALTER TABLE ONLY public.vietsub_history
    ADD CONSTRAINT vietsub_history_pkey PRIMARY KEY (asset_id, revision);

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_pkey PRIMARY KEY (id);

CREATE INDEX candidate_by_episode ON public.video_assets USING btree (episode_id) WHERE (((status)::text = 'READY'::text) AND (timeline_id IS NULL) AND (retired_at IS NULL));

CREATE UNIQUE INDEX image_job_in_flight ON public.image_jobs USING btree (title_id, kind) WHERE (state = ANY (ARRAY['STAGING'::text, 'QUEUED'::text, 'PROCESSING'::text]));

CREATE INDEX image_pending ON public.image_jobs USING btree (created_at, id) WHERE ((state = ANY (ARRAY['STAGING'::text, 'QUEUED'::text, 'PROCESSING'::text])) OR cleanup_pending);

CREATE INDEX image_queue ON public.image_jobs USING btree (queued_at, id) WHERE (state = 'QUEUED'::text);

CREATE INDEX ix_auth_sessions_ended ON public.auth_sessions USING btree (LEAST(expires_at, revoked_at), id);

CREATE INDEX ix_auth_sessions_user_created ON public.auth_sessions USING btree (user_id, created_at, id);

CREATE INDEX ix_disk_reservations_holder ON public.disk_reservations USING btree (holder_role, holder_incarnation);

CREATE INDEX ix_editorial_collections_status_name ON public.editorial_collections USING btree (status, name, id);

CREATE INDEX ix_editorial_members_title ON public.editorial_members USING btree (title_id, collection_id);

CREATE INDEX ix_encoding_jobs_status ON public.encoding_jobs USING btree (status);

CREATE INDEX ix_encoding_jobs_video_asset_id ON public.encoding_jobs USING btree (video_asset_id);

CREATE INDEX ix_encoding_waiting ON public.encoding_jobs USING btree (queued_at, id) WHERE ((status)::text = 'QUEUED'::text);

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

CREATE UNIQUE INDEX subtitle_default ON public.subtitle_tracks USING btree (asset_id) WHERE is_default;

CREATE UNIQUE INDEX subtitle_forced ON public.subtitle_tracks USING btree (asset_id) WHERE forced;

CREATE INDEX subtitle_rights_links ON public.subtitle_tracks USING btree (rights_root_id, asset_id);

CREATE UNIQUE INDEX ux_custom_lists_user_name ON public.custom_lists USING btree (user_id, lower((name)::text));

CREATE UNIQUE INDEX ux_encoding_one_writer ON public.encoding_jobs USING btree ((true)) WHERE ((status)::text = 'PROCESSING'::text);

CREATE UNIQUE INDEX ux_users_email_identity ON public.users USING btree (lower((email)::text));

CREATE UNIQUE INDEX ux_video_assets_episode_in_flight ON public.video_assets USING btree (episode_id) WHERE ((status)::text = ANY ((ARRAY['UPLOADED'::character varying, 'QUEUED'::character varying, 'PROCESSING'::character varying])::text[]));

CREATE UNIQUE INDEX ux_video_assets_hls_master ON public.video_assets USING btree (hls_bucket, hls_master_object_key) WHERE (hls_master_object_key IS NOT NULL);

CREATE INDEX video_admissions_episode ON public.video_admissions USING btree (episode_id);

CREATE CONSTRAINT TRIGGER active_vietsub AFTER UPDATE OF active_video_asset_id ON public.episodes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.active_video_asset_id IS DISTINCT FROM old.active_video_asset_id)) EXECUTE FUNCTION public.check_vietsub_release();

CREATE TRIGGER asset_assignment BEFORE INSERT OR UPDATE OF id, episode_id, timeline_id, retired_at ON public.video_assets FOR EACH ROW EXECUTE FUNCTION public.guard_asset_assignment();

CREATE TRIGGER asset_transition BEFORE INSERT OR UPDATE ON public.video_assets FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE CONSTRAINT TRIGGER assigned_timeline AFTER UPDATE OF timeline_id ON public.video_assets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.timeline_id IS DISTINCT FROM old.timeline_id)) EXECUTE FUNCTION public.check_assigned_timeline();

CREATE TRIGGER chapter_output BEFORE INSERT OR UPDATE OF chapter_candidates ON public.video_assets FOR EACH ROW EXECUTE FUNCTION public.guard_chapter_output();

CREATE CONSTRAINT TRIGGER check_payload_loss AFTER DELETE ON public.subtitle_payloads DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.reconcile_subtitle_loss();

CREATE CONSTRAINT TRIGGER check_track_loss AFTER DELETE ON public.subtitle_tracks DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.reconcile_subtitle_loss();

CREATE TRIGGER encoding_disk AFTER UPDATE OF mode ON public.disk_domains FOR EACH ROW WHEN ((((new.name)::text = 'media'::text) AND ((new.mode)::text <> (old.mode)::text))) EXECUTE FUNCTION public.encoding_disk_gate();

CREATE TRIGGER encoding_end BEFORE UPDATE OF status ON public.encoding_jobs FOR EACH ROW EXECUTE FUNCTION public.encoding_finish_guard();

CREATE CONSTRAINT TRIGGER encoding_failed_asset AFTER UPDATE OF status ON public.video_assets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status)::text = 'PROCESSING'::text) AND ((new.status)::text = 'FAILED'::text))) EXECUTE FUNCTION public.encoding_failed_pair();

CREATE CONSTRAINT TRIGGER encoding_failed_job AFTER UPDATE OF status ON public.encoding_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status)::text = 'PROCESSING'::text) AND ((new.status)::text = 'FAILED'::text))) EXECUTE FUNCTION public.encoding_failed_pair();

CREATE TRIGGER encoding_gate BEFORE UPDATE OF paused, disk_paused, backup_blocked ON public.encoding_queue_control FOR EACH ROW EXECUTE FUNCTION public.encoding_gate_changed();

CREATE TRIGGER encoding_job_age BEFORE INSERT OR UPDATE OF held, status ON public.encoding_jobs FOR EACH ROW EXECUTE FUNCTION public.encoding_age();

CREATE CONSTRAINT TRIGGER encoding_ready_asset AFTER UPDATE OF status ON public.video_assets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status)::text = 'PROCESSING'::text) AND ((new.status)::text = 'READY'::text))) EXECUTE FUNCTION public.encoding_ready_pair();

CREATE CONSTRAINT TRIGGER encoding_ready_job AFTER UPDATE OF status ON public.encoding_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((((old.status)::text = 'PROCESSING'::text) AND ((new.status)::text = 'READY'::text))) EXECUTE FUNCTION public.encoding_ready_pair();

CREATE TRIGGER episode_activated AFTER UPDATE OF active_video_asset_id ON public.episodes FOR EACH ROW WHEN (((new.active_video_asset_id IS DISTINCT FROM old.active_video_asset_id) AND (new.first_playable_at IS NULL))) EXECUTE FUNCTION public.record_first_playable();

CREATE TRIGGER episode_activation BEFORE INSERT OR UPDATE OF active_video_asset_id, activation_generation ON public.episodes FOR EACH ROW EXECUTE FUNCTION public.guard_activation();

CREATE TRIGGER episode_published AFTER UPDATE OF status ON public.episodes FOR EACH ROW WHEN ((((new.status)::text = 'PUBLISHED'::text) AND ((old.status)::text <> (new.status)::text) AND (new.first_playable_at IS NULL))) EXECUTE FUNCTION public.record_first_playable();

CREATE CONSTRAINT TRIGGER episode_vietsub AFTER INSERT OR UPDATE OF status, title_id ON public.episodes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.status)::text = 'PUBLISHED'::text)) EXECUTE FUNCTION public.check_vietsub_release();

CREATE CONSTRAINT TRIGGER frame_completeness AFTER INSERT OR DELETE OR UPDATE ON public.asset_frame_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE CONSTRAINT TRIGGER frame_selection AFTER INSERT OR UPDATE ON public.asset_frame_sets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE TRIGGER job_transition BEFORE INSERT OR UPDATE ON public.encoding_jobs FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE TRIGGER marker_edit BEFORE INSERT OR UPDATE ON public.video_marker_sets FOR EACH ROW EXECUTE FUNCTION public.guard_marker_edit();

CREATE TRIGGER remember_frame BEFORE INSERT ON public.asset_frame_sets FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();

CREATE TRIGGER remember_title_image BEFORE INSERT ON public.title_image_sets FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();

CREATE TRIGGER root_withdrawal BEFORE UPDATE ON public.subtitle_rights_roots FOR EACH ROW EXECUTE FUNCTION public.check_subtitle_root();

CREATE CONSTRAINT TRIGGER title_completeness AFTER INSERT OR DELETE OR UPDATE ON public.title_image_variants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE TRIGGER title_published AFTER UPDATE OF status ON public.titles FOR EACH ROW WHEN ((((new.status)::text = 'PUBLISHED'::text) AND ((old.status)::text <> (new.status)::text))) EXECUTE FUNCTION public.record_first_playable();

CREATE CONSTRAINT TRIGGER title_selection AFTER INSERT OR UPDATE ON public.title_image_sets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_image_selection();

CREATE CONSTRAINT TRIGGER title_vietsub AFTER INSERT OR UPDATE OF status, content_type ON public.titles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (((new.status)::text = 'PUBLISHED'::text)) EXECUTE FUNCTION public.check_vietsub_release();

CREATE TRIGGER track_rights BEFORE INSERT OR UPDATE ON public.subtitle_tracks FOR EACH ROW EXECUTE FUNCTION public.check_subtitle_root();

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT active_asset_same_episode FOREIGN KEY (id, active_video_asset_id) REFERENCES public.video_assets(episode_id, id);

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

ALTER TABLE ONLY public.editorial_collections
    ADD CONSTRAINT editorial_collections_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_collections
    ADD CONSTRAINT editorial_collections_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_hero
    ADD CONSTRAINT editorial_hero_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_home
    ADD CONSTRAINT editorial_home_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_members
    ADD CONSTRAINT editorial_members_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.editorial_collections(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_members
    ADD CONSTRAINT editorial_members_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.editorial_pins
    ADD CONSTRAINT editorial_pins_collection_id_fkey FOREIGN KEY (collection_id) REFERENCES public.editorial_collections(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.encoding_jobs
    ADD CONSTRAINT encoding_jobs_video_asset_id_fkey FOREIGN KEY (video_asset_id) REFERENCES public.video_assets(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.encoding_queue_control
    ADD CONSTRAINT encoding_queue_control_dispatch_job_id_fkey FOREIGN KEY (dispatch_job_id) REFERENCES public.encoding_jobs(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.episodes
    ADD CONSTRAINT episodes_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_admin_id_fkey FOREIGN KEY (admin_id) REFERENCES public.users(id);

ALTER TABLE ONLY public.image_jobs
    ADD CONSTRAINT image_jobs_title_id_fkey FOREIGN KEY (title_id) REFERENCES public.titles(id);

ALTER TABLE ONLY public.image_promotions
    ADD CONSTRAINT image_promotions_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.image_jobs(id);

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

ALTER TABLE ONLY public.studio_editor_drafts
    ADD CONSTRAINT studio_editor_drafts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.subtitle_payloads
    ADD CONSTRAINT subtitle_payloads_id_byte_length_digest_fkey FOREIGN KEY (id, byte_length, digest) REFERENCES public.subtitle_tracks(id, byte_length, digest) ON DELETE CASCADE;

ALTER TABLE ONLY public.subtitle_rights_roots
    ADD CONSTRAINT subtitle_rights_roots_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id);

ALTER TABLE ONLY public.subtitle_rights_roots
    ADD CONSTRAINT subtitle_rights_roots_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES public.users(id);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_root FOREIGN KEY (rights_root_id) REFERENCES public.subtitle_rights_roots(id);

ALTER TABLE ONLY public.subtitle_sets
    ADD CONSTRAINT subtitle_sets_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.video_assets(id);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.subtitle_sets(asset_id);

ALTER TABLE ONLY public.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_uploader_fkey FOREIGN KEY (uploader) REFERENCES public.users(id);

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

ALTER TABLE ONLY public.title_image_sources
    ADD CONSTRAINT title_image_sources_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.image_promotions(job_id);

ALTER TABLE ONLY public.title_image_sources
    ADD CONSTRAINT title_image_sources_version_title_id_kind_fkey FOREIGN KEY (version, title_id, kind) REFERENCES public.title_image_sets(version, title_id, kind);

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

ALTER TABLE ONLY public.video_admissions
    ADD CONSTRAINT video_admissions_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id);

ALTER TABLE ONLY public.video_admissions
    ADD CONSTRAINT video_admissions_reservation_id_fkey FOREIGN KEY (reservation_id) REFERENCES public.disk_reservations(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.video_assets
    ADD CONSTRAINT video_assets_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.video_marker_sets
    ADD CONSTRAINT video_marker_sets_asset_id_attempt_fkey FOREIGN KEY (asset_id, attempt) REFERENCES public.encoding_jobs(video_asset_id, attempt) ON DELETE CASCADE;

ALTER TABLE ONLY public.video_marker_sets
    ADD CONSTRAINT video_marker_sets_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.video_assets(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.vietsub_history
    ADD CONSTRAINT vietsub_history_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.video_assets(id);

ALTER TABLE ONLY public.vietsub_history
    ADD CONSTRAINT vietsub_history_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id);

ALTER TABLE ONLY public.vietsub_history
    ADD CONSTRAINT vietsub_history_reviewer_fkey FOREIGN KEY (reviewer) REFERENCES public.users(id);

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_episode_id_fkey FOREIGN KEY (episode_id) REFERENCES public.episodes(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.watch_history
    ADD CONSTRAINT watch_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
