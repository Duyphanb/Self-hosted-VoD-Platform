-- ADR-020 D4/D6. Keep UUIDs and reservation bindings even after manual removal of all derivatives.
CREATE TABLE public.image_version_history (
    version uuid PRIMARY KEY,
    job_id uuid,
    reservation_id uuid,
    incarnation uuid,
    published boolean NOT NULL,
    CHECK (published OR (job_id IS NOT NULL AND reservation_id IS NOT NULL AND incarnation IS NOT NULL))
);
INSERT INTO public.image_version_history(version, published)
SELECT version, true FROM public.title_image_sets UNION SELECT version, true FROM public.asset_frame_sets;

CREATE FUNCTION public.remember_image_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.remember_image_version() FROM PUBLIC;
CREATE TRIGGER remember_frame BEFORE INSERT ON public.asset_frame_sets
FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();
CREATE TRIGGER remember_title_image BEFORE INSERT ON public.title_image_sets
FOR EACH ROW EXECUTE FUNCTION public.remember_image_version();

-- Reserve before the first derivative PUT. A lost reply abandons the UUID, never guesses permission to overwrite.
CREATE FUNCTION public.reserve_frame(asset uuid, job uuid, n integer, reservation uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.reserve_frame(uuid, uuid, integer, uuid) FROM PUBLIC;

-- Invoked under a JDBC savepoint after V18 acquires all locks and writes both READY rows. The pair must
-- belong to this transaction, not a replay against a terminal attempt. Never take a catalog write grant.
CREATE FUNCTION public.publish_frame(asset uuid, job uuid, n integer, token uuid, manifest jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.publish_frame(uuid, uuid, integer, uuid, jsonb) FROM PUBLIC;

CREATE FUNCTION public.frame_discardable(job uuid, token uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT FROM public.image_version_history v JOIN public.encoding_jobs j ON j.id = v.job_id
        WHERE v.version = token AND v.job_id = job AND NOT v.published AND j.status IN ('READY', 'FAILED')
    )
$$;
REVOKE ALL ON FUNCTION public.frame_discardable(uuid, uuid) FROM PUBLIC;
