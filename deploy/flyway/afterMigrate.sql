-- #106 Flyway SQL callback, mounted only by Compose. Flyway runs it as the schema
-- owner after every migrate, including runs with nothing pending, and it resets
-- the application roles to exactly these table privileges: the backend has DML
-- on application tables except the domain mode, the worker reads and updates the encoding job and
-- video asset rows (ADR-010 claim, finish and startup recovery), and both use the disk ledger. Neither
-- touches the migration history. deploy/postgres-init.sh creates the roles and
-- validates their names, and Compose passes them as Flyway placeholders.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${backend_role}", "${worker_role}";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "${backend_role}", "${worker_role}";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${backend_role}";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${backend_role}";
REVOKE ALL ON TABLE "${flyway:table}" FROM "${backend_role}";
GRANT SELECT ON TABLE encoding_jobs, video_assets TO "${worker_role}";
DO $grants$
DECLARE
    ready regprocedure := to_regprocedure(
        'public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)');
    previous_grantee name;
BEGIN
    IF to_regclass('public.viewer_image_variants') IS NOT NULL THEN
        REVOKE ALL ON public.title_image_sets, public.title_image_variants,
            public.asset_frame_sets, public.asset_frame_variants FROM "${backend_role}";
        REVOKE INSERT, UPDATE, DELETE ON public.viewer_image_variants FROM "${backend_role}";
    END IF;
    IF to_regclass('public.image_version_history') IS NOT NULL THEN
        REVOKE ALL ON public.image_version_history FROM "${backend_role}";
        GRANT SELECT ON public.video_assets, public.encoding_jobs, public.disk_reservations,
            public.disk_ledger_holders TO vod_frame_writer;
        GRANT SELECT, INSERT ON public.asset_frame_sets, public.asset_frame_variants,
            public.image_version_history TO vod_frame_writer;
        GRANT UPDATE (published) ON public.image_version_history TO vod_frame_writer;
        GRANT EXECUTE ON FUNCTION public.reserve_frame(uuid,uuid,integer,uuid),
            public.publish_frame(uuid,uuid,integer,uuid,jsonb), public.frame_discardable(uuid,uuid) TO vod_frame_writer;
    END IF;
    IF ready IS NULL THEN
        -- Historical targets through V17 only. Never silently widen rights on an incomplete V18.
        IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.titles')
                   AND attname = 'first_playable_at' AND NOT attisdropped) THEN
            RAISE EXCEPTION 'Missing fenced READY function';
        END IF;
        GRANT UPDATE ON TABLE encoding_jobs, video_assets TO "${worker_role}";
    ELSE
        REVOKE ALL ON TABLE public.video_assets, public.encoding_jobs FROM PUBLIC;
        GRANT UPDATE (status, failure_reason, updated_at) ON public.video_assets TO "${worker_role}";
        GRANT UPDATE (status, started_at, finished_at, error_message) ON public.encoding_jobs TO "${worker_role}";
        IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = ready AND proowner = current_user::regrole
                       AND prosecdef AND provolatile = 'v' AND proconfig = ARRAY['search_path=pg_catalog, pg_temp']) THEN
            RAISE EXCEPTION 'Unsafe READY function';
        END IF;
        -- Revoke explicit default grants and obsolete identities before restoring only the current worker.
        REVOKE ALL ON FUNCTION public.finish_ready(
            uuid, uuid, integer, text, text, integer, integer, integer, text, integer, jsonb
        ) FROM PUBLIC;
        FOR previous_grantee IN
            SELECT DISTINCT pg_get_userbyid(a.grantee)
            FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
            WHERE p.oid = ready AND a.grantee <> p.proowner AND a.grantee <> 0
        LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', ready, previous_grantee);
        END LOOP;
        GRANT EXECUTE ON FUNCTION public.finish_ready(
            uuid, uuid, integer, text, text, integer, integer, integer, text, integer, jsonb
        ) TO "${worker_role}";
    END IF;
    IF to_regclass('public.disk_domains') IS NOT NULL THEN
        REVOKE INSERT, DELETE, UPDATE ON disk_domains FROM "${backend_role}";
        GRANT SELECT, UPDATE (updated_at) ON disk_domains TO "${backend_role}", "${worker_role}";
        GRANT SELECT, INSERT, UPDATE ON disk_ledger_holders TO "${worker_role}";
        GRANT SELECT, INSERT, UPDATE, DELETE ON disk_reservations TO "${worker_role}";
    END IF;
END
$grants$;
