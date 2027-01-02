-- #371. One writer fence spans V36, V37 and the role callback. Keep V8's exact choice
-- (even when unapproved) and compare V26's released subset separately before committing.
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.titles, public.episodes, public.video_assets, public.encoding_jobs,
    public.playback_progress, public.subtitle_tracks, public.subtitle_payloads,
    public.vietsub_history, public.subtitle_sets IN ACCESS EXCLUSIVE MODE;

-- The Flyway role does not have TEMP. A failed transaction rolls this relation back.
CREATE TABLE public.s5_winner_check AS
SELECT c.episode_id, c.asset_id, c.duration_seconds, r.asset_id IS NOT NULL AS released,
       r.asset_id IS NOT NULL AND e.status = 'PUBLISHED' AND t.status = 'PUBLISHED' AS visible,
       gen_random_uuid() AS timeline_id
FROM public.current_episode_assets c
JOIN public.episodes e ON e.id = c.episode_id
JOIN public.titles t ON t.id = e.title_id
LEFT JOIN public.released_episode_assets r ON r.asset_id = c.asset_id AND r.episode_id = c.episode_id;
ALTER TABLE public.s5_winner_check ADD PRIMARY KEY (episode_id);

DO $$
BEGIN
    IF EXISTS (SELECT FROM public.video_admissions)
        OR EXISTS (SELECT FROM public.encoding_jobs WHERE status IN ('PROCESSING', 'QUEUED'))
        OR EXISTS (SELECT FROM public.video_assets WHERE status IN ('UPLOADED', 'PROCESSING', 'QUEUED'))
        OR EXISTS (SELECT FROM public.disk_reservations) THEN
        RAISE EXCEPTION 'S5 requires a drained stack';
    END IF;
    IF EXISTS (
        SELECT FROM public.s5_winner_check c JOIN public.video_assets a ON a.id = c.asset_id
        LEFT JOIN LATERAL (
            SELECT j.attempt, j.status FROM public.encoding_jobs j
            WHERE j.video_asset_id = a.id ORDER BY j.attempt DESC LIMIT 1
        ) last_job ON true
        WHERE (a.status = 'READY' AND last_job.status = 'READY' AND last_job.attempt > 0
           AND c.duration_seconds > 0 AND btrim(a.hls_bucket) <> ''
           AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || last_job.attempt || '/master.m3u8')
            IS NOT TRUE
    ) THEN
        RAISE EXCEPTION 'S5 winner has no matching READY attempt or playable metadata';
    END IF;
    IF EXISTS (SELECT FROM public.playback_progress p LEFT JOIN public.s5_winner_check c USING (episode_id)
               WHERE c.asset_id IS NULL) THEN
        RAISE EXCEPTION 'S5 progress has no winner';
    END IF;
    IF EXISTS (SELECT FROM public.subtitle_tracks WHERE origin <> 'OWN') THEN
        RAISE EXCEPTION 'S5 cannot infer legacy carried subtitle rights';
    END IF;
END $$;

ALTER TABLE public.video_assets
    ADD COLUMN timeline_id uuid,
    ADD COLUMN retired_at timestamptz,
    ADD COLUMN hard_cleanup_required boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT asset_episode_identity UNIQUE (episode_id, id),
    ADD CONSTRAINT asset_activation_status CHECK (
        status = 'READY' OR (timeline_id IS NULL AND retired_at IS NULL AND NOT hard_cleanup_required)
    );
ALTER TABLE public.episodes
    ADD COLUMN active_video_asset_id uuid,
    ADD COLUMN activation_generation bigint NOT NULL DEFAULT 0,
    ADD CONSTRAINT episode_activation_generation CHECK (
        (active_video_asset_id IS NULL AND activation_generation = 0)
        OR (active_video_asset_id IS NOT NULL AND activation_generation > 0)
    );
ALTER TABLE public.playback_progress ADD COLUMN timeline_id uuid;

UPDATE public.video_assets a SET timeline_id = c.timeline_id
FROM public.s5_winner_check c WHERE a.id = c.asset_id;
UPDATE public.video_assets SET retired_at = transaction_timestamp()
WHERE status = 'READY' AND timeline_id IS NULL;
UPDATE public.episodes e SET active_video_asset_id = c.asset_id, activation_generation = 1
FROM public.s5_winner_check c WHERE e.id = c.episode_id;
UPDATE public.playback_progress p SET timeline_id = c.timeline_id
FROM public.s5_winner_check c WHERE p.episode_id = c.episode_id;
ALTER TABLE public.playback_progress ALTER COLUMN timeline_id SET NOT NULL;
ALTER TABLE public.episodes ADD CONSTRAINT active_asset_same_episode
    FOREIGN KEY (id, active_video_asset_id) REFERENCES public.video_assets (episode_id, id);
CREATE INDEX candidate_by_episode ON public.video_assets (episode_id)
    WHERE status = 'READY' AND timeline_id IS NULL AND retired_at IS NULL;

-- Keep the original position and history. A new cut invalidates only the position read by clients.
CREATE VIEW public.effective_playback_progress AS
SELECT p.user_id, p.episode_id,
       CASE WHEN p.timeline_id = selected.timeline_id THEN p.current_seconds ELSE 0 END AS current_seconds,
       p.duration_seconds, p.finished, p.last_played_at, p.created_at, p.updated_at
FROM public.playback_progress p JOIN public.episodes e ON e.id = p.episode_id
LEFT JOIN public.video_assets selected ON selected.id = e.active_video_asset_id;

-- A root outlives its original track. Editing or adopting a copy cannot grant fresh rights.
CREATE TABLE public.subtitle_rights_roots (
    id uuid PRIMARY KEY,
    episode_id uuid NOT NULL REFERENCES public.episodes,
    revoked_at timestamptz,
    revoked_by uuid REFERENCES public.users,
    reason text,
    CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND reason IS NULL)
        OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND reason IS NOT NULL AND reason ~ '[^[:space:]]'))
);
INSERT INTO public.subtitle_rights_roots (id, episode_id)
SELECT tr.id, a.episode_id FROM public.subtitle_tracks tr JOIN public.video_assets a ON a.id = tr.asset_id;
ALTER TABLE public.subtitle_tracks ADD COLUMN rights_root_id uuid;
UPDATE public.subtitle_tracks SET rights_root_id = id;
ALTER TABLE public.subtitle_tracks
    ALTER COLUMN rights_root_id SET NOT NULL,
    ADD CONSTRAINT subtitle_root FOREIGN KEY (rights_root_id) REFERENCES public.subtitle_rights_roots;
CREATE INDEX subtitle_rights_links ON public.subtitle_tracks (rights_root_id, asset_id);

CREATE OR REPLACE VIEW public.current_episode_assets AS
SELECT e.id AS episode_id, a.id AS asset_id, a.duration_seconds
FROM public.episodes e JOIN public.video_assets a ON a.id = e.active_video_asset_id AND a.episode_id = e.id
WHERE a.status = 'READY' AND a.timeline_id IS NOT NULL AND a.retired_at IS NULL;

CREATE OR REPLACE VIEW public.released_episode_assets AS
SELECT c.* FROM public.current_episode_assets c JOIN public.video_assets a ON a.id = c.asset_id
JOIN public.vietsub_reviews r ON r.asset_id = a.id AND r.episode_id = c.episode_id
JOIN public.subtitle_sets s ON s.asset_id = a.id AND s.revision = r.set_revision
JOIN public.encoding_jobs j ON j.video_asset_id = a.id AND j.attempt::text = r.attempt AND j.status = 'READY'
LEFT JOIN public.subtitle_integrity i ON i.asset_id = a.id
WHERE r.status = 'APPROVED' AND NOT a.hard_cleanup_required
AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || r.attempt || '/master.m3u8'
AND NOT EXISTS (SELECT FROM public.encoding_jobs later WHERE later.video_asset_id = a.id AND later.attempt > j.attempt)
AND NOT EXISTS (
    SELECT FROM public.subtitle_tracks tr JOIN public.subtitle_rights_roots root ON root.id = tr.rights_root_id
    WHERE tr.asset_id = a.id AND (root.revoked_at IS NOT NULL OR root.episode_id <> c.episode_id)
)
AND r.digests = coalesce(i.digests, '{}'::jsonb)
AND ((r.mode = 'HARD' AND i.asset_id IS NULL) OR (r.mode = 'SIDECAR' AND i.dialogue AND i.intact));

DO $$
BEGIN
    IF EXISTS (
        WITH actual AS (
            SELECT c.episode_id, c.asset_id, c.duration_seconds, r.asset_id IS NOT NULL AS released,
                   r.asset_id IS NOT NULL AND e.status = 'PUBLISHED' AND t.status = 'PUBLISHED' AS visible,
                   a.timeline_id
            FROM public.current_episode_assets c
            JOIN public.video_assets a ON a.id = c.asset_id
            JOIN public.episodes e ON e.id = c.episode_id
            JOIN public.titles t ON t.id = e.title_id
            LEFT JOIN public.released_episode_assets r ON r.asset_id = c.asset_id AND r.episode_id = c.episode_id
        )
        (TABLE actual EXCEPT TABLE public.s5_winner_check)
        UNION ALL
        (TABLE public.s5_winner_check EXCEPT TABLE actual)
    ) OR EXISTS (
        SELECT FROM public.playback_progress p JOIN public.s5_winner_check c USING (episode_id)
        WHERE p.timeline_id IS DISTINCT FROM c.timeline_id
    ) OR EXISTS (
        SELECT FROM public.video_assets WHERE status = 'READY' AND timeline_id IS NULL AND retired_at IS NULL
    ) THEN
        RAISE EXCEPTION 'S5 changed the current, released, visible or resume mapping';
    END IF;
END $$;
DROP TABLE public.s5_winner_check;

CREATE FUNCTION public.check_subtitle_root() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.check_subtitle_root() FROM PUBLIC;
CREATE TRIGGER track_rights BEFORE INSERT OR UPDATE ON public.subtitle_tracks
    FOR EACH ROW EXECUTE FUNCTION public.check_subtitle_root();
CREATE TRIGGER root_withdrawal BEFORE UPDATE ON public.subtitle_rights_roots
    FOR EACH ROW EXECUTE FUNCTION public.check_subtitle_root();

-- The application locks title, episode, then assets. Only changes to the activation
-- columns acquire catalog locks here. Finishing an encode never changes these columns.
CREATE FUNCTION public.guard_asset_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.guard_asset_assignment() FROM PUBLIC;
CREATE TRIGGER asset_assignment BEFORE INSERT OR UPDATE OF id, episode_id, timeline_id, retired_at ON public.video_assets
    FOR EACH ROW EXECUTE FUNCTION public.guard_asset_assignment();

CREATE FUNCTION public.check_assigned_timeline() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM public.current_episode_assets c JOIN public.video_assets a ON a.id = c.asset_id
        WHERE c.episode_id = NEW.episode_id AND c.asset_id = NEW.id AND a.timeline_id = NEW.timeline_id
    ) THEN
        RAISE EXCEPTION 'Timeline changed without activation' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.check_assigned_timeline() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER assigned_timeline AFTER UPDATE OF timeline_id ON public.video_assets
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.timeline_id IS DISTINCT FROM OLD.timeline_id)
    EXECUTE FUNCTION public.check_assigned_timeline();

CREATE FUNCTION public.guard_activation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.guard_activation() FROM PUBLIC;
CREATE TRIGGER episode_activation BEFORE INSERT OR UPDATE OF active_video_asset_id, activation_generation
    ON public.episodes FOR EACH ROW EXECUTE FUNCTION public.guard_activation();

CREATE OR REPLACE FUNCTION public.check_vietsub_release() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
CREATE CONSTRAINT TRIGGER active_vietsub AFTER UPDATE OF active_video_asset_id ON public.episodes
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.active_video_asset_id IS DISTINCT FROM OLD.active_video_asset_id)
    EXECUTE FUNCTION public.check_vietsub_release();

-- S5 hands the READY pair back to the worker. No catalog lock or milestone on completion.
DROP TRIGGER IF EXISTS job_ready ON public.encoding_jobs;
DO $$
DECLARE
    legacy regprocedure := to_regprocedure(
        'public.finish_ready(uuid,uuid,integer,text,text,integer,integer,integer,text,integer,jsonb)');
    grantee_name name;
BEGIN
    IF legacy IS NOT NULL THEN
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', legacy);
        FOR grantee_name IN
            SELECT DISTINCT pg_get_userbyid(a.grantee)
            FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
            WHERE p.oid = legacy AND a.grantee NOT IN (0, p.proowner)
        LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', legacy, grantee_name);
        END LOOP;
        EXECUTE format('DROP FUNCTION %s', legacy);
    END IF;
END $$;

-- The API has INSERT, the worker has column-scoped UPDATE and no INSERT.
-- Check the invoker before looking at any session claim settings.
CREATE OR REPLACE FUNCTION public.guard_encoding_transition() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.guard_encoding_transition() FROM PUBLIC;
DROP TRIGGER IF EXISTS asset_transition ON public.video_assets;
DROP TRIGGER IF EXISTS job_transition ON public.encoding_jobs;
CREATE TRIGGER asset_transition BEFORE INSERT OR UPDATE ON public.video_assets
    FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();
CREATE TRIGGER job_transition BEFORE INSERT OR UPDATE ON public.encoding_jobs
    FOR EACH ROW EXECUTE FUNCTION public.guard_encoding_transition();

CREATE FUNCTION public.encoding_ready_pair() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_ready_pair() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER encoding_ready_asset AFTER UPDATE OF status ON public.video_assets
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.status = 'PROCESSING' AND NEW.status = 'READY') EXECUTE FUNCTION public.encoding_ready_pair();
CREATE CONSTRAINT TRIGGER encoding_ready_job AFTER UPDATE OF status ON public.encoding_jobs
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.status = 'PROCESSING' AND NEW.status = 'READY') EXECUTE FUNCTION public.encoding_ready_pair();
