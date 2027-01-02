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
    IF to_regclass('public.video_marker_sets') IS NOT NULL OR EXISTS (
        SELECT FROM pg_attribute WHERE attrelid='public.video_assets'::regclass
            AND attname='chapter_candidates' AND NOT attisdropped
    ) THEN
        IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='chapter_output' AND tgenabled IN ('O','A')
                       AND tgrelid='public.video_assets'::regclass
                       AND tgfoid=to_regprocedure('public.guard_chapter_output()'))
            OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgname='marker_edit' AND tgenabled IN ('O','A')
                       AND tgrelid=to_regclass('public.video_marker_sets')
                       AND tgfoid=to_regprocedure('public.guard_marker_edit()')) THEN
            RAISE EXCEPTION 'Missing chapter or marker guard';
        END IF;
        REVOKE ALL ON public.video_marker_sets FROM PUBLIC, "${worker_role}", "${backend_role}";
        GRANT SELECT, INSERT, UPDATE (revision, confirmed_revision, draft, own, carried,
                                     source_asset_id, source_attempt, source_revision)
            ON public.video_marker_sets TO "${backend_role}";
        GRANT UPDATE (chapter_candidates) ON public.video_assets TO "${worker_role}";
        IF has_table_privilege('${worker_role}', 'public.video_marker_sets', 'SELECT,INSERT,UPDATE,DELETE')
            OR has_table_privilege('${backend_role}', 'public.video_marker_sets', 'UPDATE,DELETE')
            OR has_column_privilege('${backend_role}', 'public.video_marker_sets', 'attempt', 'UPDATE') THEN
            RAISE EXCEPTION 'Excessive marker privileges';
        END IF;
    END IF;
    IF to_regclass('public.studio_editor_drafts') IS NOT NULL THEN
        REVOKE ALL ON public.studio_editor_drafts FROM PUBLIC, "${worker_role}";
        REVOKE DELETE ON public.studio_editor_drafts FROM "${backend_role}";
    END IF;
    IF to_regclass('public.viewer_image_variants') IS NOT NULL THEN
        REVOKE ALL ON public.title_image_sets, public.title_image_variants,
            public.asset_frame_sets, public.asset_frame_variants FROM "${backend_role}";
        REVOKE INSERT, UPDATE, DELETE ON public.viewer_image_variants FROM "${backend_role}";
    END IF;
    IF to_regclass('public.image_jobs') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.image_jobs FROM "${backend_role}";
        GRANT INSERT (id, request_key, admin_id, title_id, kind, state, upload_reservation_id, writer_incarnation),
              UPDATE (state, byte_length, sha256, media_type, queued_at, failure_code, cleanup_pending)
              ON public.image_jobs TO "${backend_role}";
    END IF;
    IF to_regclass('public.image_promotions') IS NOT NULL THEN
        REVOKE ALL ON public.image_promotions, public.title_image_sources FROM "${backend_role}";
        GRANT SELECT, INSERT ON public.image_promotions, public.title_image_sources,
            public.title_image_sets, public.title_image_variants TO vod_frame_writer;
        GRANT UPDATE (is_current, superseded_at) ON public.title_image_sets TO vod_frame_writer;
        GRANT SELECT, UPDATE (state, worker_incarnation, sandbox_reservation_id, fence, exchange_id,
            retry_count, retry_after, failure_code, cleanup_pending) ON public.image_jobs TO vod_frame_writer;
        -- PostgreSQL row locks require UPDATE privilege on at least one column. The non-login
        -- role exposes only fixed functions and performs no UPDATE of titles or ledger holders.
        GRANT SELECT (id, status), UPDATE (id) ON public.titles TO vod_frame_writer;
        GRANT UPDATE (registered_at) ON public.disk_ledger_holders TO vod_frame_writer;
        GRANT EXECUTE ON FUNCTION public.artwork_step(text,uuid,uuid,bigint,uuid,jsonb) TO vod_frame_writer;
    END IF;
    IF to_regclass('public.admin_image_variants') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.admin_image_variants FROM "${backend_role}";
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
    IF to_regclass('public.subtitle_rights_roots') IS NOT NULL THEN
        -- S5 changes READY authority at the same writer fence as the pointer view.
        -- A broken hybrid must never reach the legacy table-wide UPDATE grant.
        IF ready IS NOT NULL OR to_regprocedure('public.encoding_ready_pair()') IS NULL
           OR to_regprocedure('public.guard_activation()') IS NULL
           OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.encoding_jobs'::regclass
                      AND tgname = 'job_ready')
           OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('O','A') AND NOT tgisinternal AND (
               (tgrelid = 'public.episodes'::regclass AND tgname = 'episode_activation'
                    AND tgfoid = to_regprocedure('public.guard_activation()'))
               OR (tgrelid = 'public.video_assets'::regclass AND tgname = 'encoding_ready_asset'
                    AND tgfoid = to_regprocedure('public.encoding_ready_pair()') AND tginitdeferred)
               OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'encoding_ready_job'
                    AND tgfoid = to_regprocedure('public.encoding_ready_pair()') AND tginitdeferred)
               OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'job_transition'
                    AND tgfoid = to_regprocedure('public.guard_encoding_transition()'))
               OR (tgrelid = 'public.video_assets'::regclass AND tgname = 'asset_transition'
                    AND tgfoid = to_regprocedure('public.guard_encoding_transition()'))
               OR (tgrelid = 'public.encoding_jobs'::regclass AND tgname = 'encoding_end'
                    AND tgfoid = to_regprocedure('public.encoding_finish_guard()')))) <> 6
           OR (EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.episodes'::regclass
                       AND attname = 'first_playable_at' AND NOT attisdropped)
               AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.episodes'::regclass
                               AND tgname = 'episode_activated' AND tgenabled IN ('O','A')
                               AND tgfoid = to_regprocedure('public.record_first_playable()'))) THEN
            RAISE EXCEPTION 'Missing S5 activation or READY guard';
        END IF;
        REVOKE ALL ON TABLE public.video_assets, public.encoding_jobs, public.subtitle_rights_roots FROM PUBLIC;
        REVOKE ALL ON public.effective_playback_progress FROM PUBLIC, "${backend_role}", "${worker_role}";
        GRANT SELECT ON public.effective_playback_progress TO "${backend_role}";
        REVOKE ALL ON public.subtitle_rights_roots FROM "${backend_role}", "${worker_role}";
        GRANT SELECT, INSERT, UPDATE (revoked_by, revoked_at, reason)
            ON public.subtitle_rights_roots TO "${backend_role}";
        GRANT UPDATE (status, failure_reason, updated_at, hls_bucket, hls_master_object_key, duration_seconds,
                      width, height, codec, bitrate, source_streams) ON public.video_assets TO "${worker_role}";
        GRANT UPDATE (status, started_at, finished_at, error_message) ON public.encoding_jobs TO "${worker_role}";
        IF has_table_privilege('${worker_role}', 'public.video_assets', 'UPDATE,INSERT,DELETE')
           OR has_table_privilege('${worker_role}', 'public.encoding_jobs', 'UPDATE,INSERT,DELETE')
           OR has_column_privilege('${worker_role}', 'public.video_assets', 'episode_id', 'UPDATE')
           OR has_column_privilege('${worker_role}', 'public.encoding_jobs', 'claim_id', 'UPDATE')
           OR has_any_column_privilege('${worker_role}', 'public.episodes', 'UPDATE')
           OR has_any_column_privilege('${worker_role}', 'public.subtitle_rights_roots', 'SELECT,UPDATE') THEN
            RAISE EXCEPTION 'Excessive S5 worker privileges';
        END IF;
    ELSIF ready IS NULL THEN
        -- Historical targets through V17 only. Never silently widen rights on an incomplete V18.
        IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.titles')
                   AND attname = 'first_playable_at' AND NOT attisdropped)
           OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = to_regclass('public.episodes')
                      AND attname = 'activation_generation' AND NOT attisdropped)
           OR to_regprocedure('public.encoding_ready_pair()') IS NOT NULL THEN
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
    IF to_regprocedure('public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint)') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION public.disk_reserve_sandbox(uuid,uuid,uuid,bigint,bigint),
            public.disk_release_sandbox(uuid,uuid) TO "${worker_role}";
    END IF;
    IF to_regclass('public.encoding_queue_control') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.encoding_queue_control, public.encoding_waiting FROM "${backend_role}";
        GRANT UPDATE (paused, revision, aging_seconds, dispatch_job_id, dispatch_generation, dispatch_at)
            ON public.encoding_queue_control TO "${backend_role}";
        GRANT EXECUTE ON FUNCTION public.encoding_dispatch(bigint,integer) TO "${backend_role}";
        GRANT SELECT (dispatch_job_id) ON public.encoding_queue_control TO "${worker_role}";
        GRANT EXECUTE ON FUNCTION public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean),
            public.encoding_heartbeat(uuid,uuid,integer,uuid,uuid),
            public.encoding_cancel_stopped(uuid,uuid,integer,uuid,uuid) TO "${worker_role}";
    END IF;
    IF to_regclass('public.disk_domains') IS NOT NULL THEN
        REVOKE INSERT, DELETE, UPDATE ON disk_domains FROM "${backend_role}";
        GRANT SELECT, UPDATE (updated_at) ON disk_domains TO "${backend_role}", "${worker_role}";
        GRANT SELECT, INSERT, UPDATE ON disk_ledger_holders TO "${worker_role}";
        GRANT SELECT, INSERT, UPDATE, DELETE ON disk_reservations TO "${worker_role}";
    END IF;
END
$grants$;
