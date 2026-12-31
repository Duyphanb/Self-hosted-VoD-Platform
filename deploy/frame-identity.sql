-- Run inside the postgres-init transaction. No role membership, including for the Flyway login.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vod_frame_writer') THEN
        CREATE ROLE vod_frame_writer NOLOGIN;
    END IF;
    IF EXISTS (SELECT FROM pg_roles r WHERE rolname = 'vod_frame_writer' AND
            (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
             OR EXISTS (SELECT FROM pg_auth_members WHERE roleid = r.oid OR member = r.oid))) THEN
        RAISE EXCEPTION 'Unsafe frame writer';
    END IF;
END $$;
GRANT USAGE ON SCHEMA public TO vod_frame_writer;
CREATE SCHEMA IF NOT EXISTS frame_api AUTHORIZATION vod_frame_writer;
REVOKE ALL ON SCHEMA frame_api FROM PUBLIC;
SET LOCAL ROLE vod_frame_writer;

-- Resolve the invoker functions only on execution, after Flyway has installed V21.
CREATE OR REPLACE FUNCTION frame_api.reserve_frame(uuid, uuid, integer, uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RETURN public.reserve_frame($1, $2, $3, $4);
END $$;
CREATE OR REPLACE FUNCTION frame_api.publish_frame(uuid, uuid, integer, uuid, jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM public.publish_frame($1, $2, $3, $4, $5);
END $$;
CREATE OR REPLACE FUNCTION frame_api.frame_discardable(uuid, uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RETURN public.frame_discardable($1, $2);
END $$;

CREATE OR REPLACE FUNCTION frame_api.artwork_step(text, uuid, uuid, bigint, uuid, jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RETURN public.artwork_step($1, $2, $3, $4, $5, $6);
END $$;

-- Startup has no in-memory manifest after a crash. Only a terminal failed attempt may
-- reclaim its own unpublished namespace. Never expose other jobs or enumerate the bucket.
CREATE OR REPLACE FUNCTION frame_api.abandoned_frames(uuid, uuid, integer)
RETURNS SETOF uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    RETURN QUERY SELECT v.version
        FROM public.image_version_history v JOIN public.encoding_jobs j ON j.id = v.job_id
        WHERE j.video_asset_id = $1 AND j.id = $2 AND j.attempt = $3 AND j.status IN ('FAILED', 'CANCELLED')
          AND NOT v.published AND NOT EXISTS (
              SELECT FROM public.asset_frame_sets f WHERE f.version = v.version);
END $$;

DO $$
DECLARE
    old_role name;
    signature regprocedure;
BEGIN
    IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname = 'frame_api' AND nspowner = current_user::regrole)
        THEN RAISE EXCEPTION 'Unsafe frame namespace'; END IF;
    FOR old_role IN SELECT pg_get_userbyid(a.grantee) FROM pg_namespace n, aclexplode(n.nspacl) a
            WHERE n.nspname = 'frame_api' AND a.grantee NOT IN (0, n.nspowner) LOOP
        EXECUTE format('REVOKE ALL ON SCHEMA frame_api FROM %I', old_role);
    END LOOP;
    FOREACH signature IN ARRAY ARRAY[
        'frame_api.artwork_step(text,uuid,uuid,bigint,uuid,jsonb)'::regprocedure,
        'frame_api.reserve_frame(uuid,uuid,integer,uuid)'::regprocedure,
        'frame_api.publish_frame(uuid,uuid,integer,uuid,jsonb)'::regprocedure,
        'frame_api.abandoned_frames(uuid,uuid,integer)'::regprocedure,
        'frame_api.frame_discardable(uuid,uuid)'::regprocedure
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', signature);
        FOR old_role IN SELECT pg_get_userbyid(a.grantee) FROM pg_proc p, aclexplode(p.proacl) a
                WHERE p.oid = signature AND a.grantee NOT IN (0, p.proowner) LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', signature, old_role);
        END LOOP;
    END LOOP;
END $$;
GRANT USAGE ON SCHEMA frame_api TO :"worker_user";
GRANT EXECUTE ON FUNCTION frame_api.reserve_frame(uuid,uuid,integer,uuid),
    frame_api.abandoned_frames(uuid,uuid,integer), frame_api.publish_frame(uuid,uuid,integer,uuid,jsonb),
    frame_api.frame_discardable(uuid,uuid), frame_api.artwork_step(text,uuid,uuid,bigint,uuid,jsonb)
    TO :"worker_user";
RESET ROLE;
