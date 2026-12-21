-- The token is allocated before any promotion PUT. Keep it after compensation or manual purge.
CREATE TABLE public.image_promotions (
    job_id uuid PRIMARY KEY REFERENCES public.image_jobs,
    version uuid NOT NULL UNIQUE,
    fence bigint NOT NULL CHECK (fence > 0),
    manifest jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public.title_image_sources (
    version uuid PRIMARY KEY,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    job_id uuid NOT NULL UNIQUE REFERENCES public.image_promotions(job_id),
    byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
    sha256 bytea NOT NULL CHECK (octet_length(sha256)=32),
    media_type text NOT NULL CHECK (media_type IN ('image/png','image/jpeg','image/webp')),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 4096),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 4096),
    orientation integer NOT NULL CHECK (orientation BETWEEN 1 AND 8),
    crop_width integer NOT NULL CHECK (crop_width > 0),
    crop_height integer NOT NULL CHECK (crop_height > 0),
    object_key text GENERATED ALWAYS AS
        ('sources/title-images/' || title_id::text || '/' || kind || '/' || version::text || '/source') STORED UNIQUE,
    FOREIGN KEY (version,title_id,kind) REFERENCES public.title_image_sets(version,title_id,kind),
    CHECK (width * height <= 12000000),
    CHECK (crop_width <= CASE WHEN orientation >= 5 THEN height ELSE width END),
    CHECK (crop_height <= CASE WHEN orientation >= 5 THEN width ELSE height END),
    CHECK (CASE kind WHEN 'poster' THEN crop_width * 3 = crop_height * 2 AND crop_width >= 192
          ELSE crop_width * 9 = crop_height * 16 AND crop_width >= 320 END)
);

-- Called through frame_api by the single registered worker. No storage calls in this transaction.
CREATE FUNCTION public.artwork_step(action text, owner_id uuid, job uuid, expected bigint,
                                     token uuid, payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.artwork_step(text,uuid,uuid,bigint,uuid,jsonb) FROM PUBLIC;
