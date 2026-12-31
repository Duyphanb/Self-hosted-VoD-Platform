-- D34 requires a quiet old installation. Do not guess which old deliveries were acknowledged.
DO $$
BEGIN
    IF EXISTS (SELECT FROM video_assets WHERE status IN ('UPLOADED','QUEUED','PROCESSING'))
       OR EXISTS (SELECT FROM encoding_jobs WHERE status IN ('QUEUED','PROCESSING'))
       OR EXISTS (SELECT FROM video_admissions)
       OR EXISTS (SELECT FROM disk_reservations WHERE kind IN ('ENCODE_JOB','UPLOAD_REQUEST')) THEN
        RAISE EXCEPTION 'Drain video admissions, jobs and reservations before migrating the encoding queue';
    END IF;
END $$;

ALTER TABLE video_assets DROP CONSTRAINT video_assets_status_check,
    ADD CONSTRAINT video_assets_status_check
        CHECK (status IN ('UPLOADED','QUEUED','PROCESSING','READY','FAILED','CANCELLED'));
ALTER TABLE encoding_jobs DROP CONSTRAINT encoding_jobs_status_check,
    ADD CONSTRAINT encoding_jobs_status_check
        CHECK (status IN ('QUEUED','PROCESSING','READY','FAILED','CANCELLED')),
    ADD COLUMN base_priority smallint NOT NULL DEFAULT 1 CHECK (base_priority BETWEEN 0 AND 2),
    ADD COLUMN held boolean NOT NULL DEFAULT false,
    ADD COLUMN revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    ADD COLUMN eligible_ms bigint NOT NULL DEFAULT 0 CHECK (eligible_ms >= 0),
    ADD COLUMN eligible_since bigint,
    ADD COLUMN claim_id uuid,
    ADD COLUMN worker_incarnation uuid,
    ADD COLUMN heartbeat_at timestamptz,
    ADD COLUMN stop_requested_at timestamptz,
    ADD COLUMN reconciled_at timestamptz;
CREATE UNIQUE INDEX ux_encoding_one_writer ON encoding_jobs ((true)) WHERE status = 'PROCESSING';
CREATE INDEX ix_encoding_waiting ON encoding_jobs (queued_at, id) WHERE status = 'QUEUED';

CREATE TABLE encoding_queue_control (
    singleton boolean PRIMARY KEY CHECK (singleton),
    paused boolean NOT NULL DEFAULT false,
    disk_paused boolean NOT NULL,
    backup_blocked boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 0,
    open_ms bigint NOT NULL DEFAULT 0,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    aging_seconds integer NOT NULL DEFAULT 1800 CHECK (aging_seconds > 0),
    dispatch_job_id uuid REFERENCES encoding_jobs(id) ON DELETE SET NULL,
    dispatch_generation bigint NOT NULL DEFAULT 0,
    dispatch_at timestamptz
);
INSERT INTO encoding_queue_control(singleton,disk_paused)
    VALUES (true,(SELECT mode = 'PAUSED' FROM disk_domains WHERE name='media'));

-- A single, monotonically accumulated clock avoids scanning every queued job on a gate transition.
CREATE FUNCTION public.encoding_elapsed(q public.encoding_queue_control, at_time timestamptz)
RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT q.open_ms + CASE WHEN q.paused OR q.disk_paused OR q.backup_blocked THEN 0
        ELSE greatest(0, floor(extract(epoch FROM (at_time - q.changed_at)) * 1000)::bigint) END
$$;

CREATE FUNCTION public.encoding_gate_changed() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER encoding_gate BEFORE UPDATE OF paused,disk_paused,backup_blocked ON encoding_queue_control
    FOR EACH ROW EXECUTE FUNCTION public.encoding_gate_changed();

CREATE FUNCTION public.encoding_disk_gate() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE public.encoding_queue_control SET disk_paused=(NEW.mode='PAUSED') WHERE singleton;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.encoding_disk_gate() FROM PUBLIC;
CREATE TRIGGER encoding_disk AFTER UPDATE OF mode ON disk_domains FOR EACH ROW
    WHEN (NEW.name='media' AND NEW.mode<>OLD.mode) EXECUTE FUNCTION public.encoding_disk_gate();

CREATE FUNCTION public.encoding_age() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER encoding_job_age BEFORE INSERT OR UPDATE OF held,status ON encoding_jobs
    FOR EACH ROW EXECUTE FUNCTION public.encoding_age();

CREATE VIEW public.encoding_waiting AS
WITH wait AS (
    SELECT j.id, j.video_asset_id, j.attempt, j.queued_at, j.base_priority, j.held, c.aging_seconds,
           j.eligible_ms + CASE WHEN j.held THEN 0 ELSE
               greatest(0,public.encoding_elapsed(c,statement_timestamp())-j.eligible_since) END AS waited
    FROM public.encoding_jobs j JOIN public.video_assets a ON j.video_asset_id=a.id
    CROSS JOIN public.encoding_queue_control c
    WHERE j.status='QUEUED' AND a.status='QUEUED'
      AND NOT EXISTS (SELECT FROM public.encoding_jobs n WHERE n.video_asset_id=j.video_asset_id
                      AND n.attempt>j.attempt)
), scores AS (
    SELECT id,video_asset_id,attempt,queued_at,held,waited/1000 AS eligible_seconds,
           least(2,base_priority+waited/1000/aging_seconds)::integer AS effective_priority
    FROM wait
)
SELECT scores.*, CASE WHEN NOT held THEN row_number() OVER (
    ORDER BY held,effective_priority DESC,queued_at,id) END AS rank
FROM scores;

-- Caller serializes with gate/job controls through the singleton row. All remote I/O follows commit.
CREATE FUNCTION public.encoding_dispatch(grace_ms bigint, aging integer)
RETURNS TABLE(job_id uuid,asset_id uuid,attempt_no integer,generation bigint)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_dispatch(bigint,integer) FROM PUBLIC;

-- Worker uses only these typed operations on queue control. It never receives general write access to it.
CREATE FUNCTION public.encoding_acquire(jid uuid, aid uuid, n integer, owner_id uuid, token uuid, refused boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_acquire(uuid,uuid,integer,uuid,uuid,boolean) FROM PUBLIC;

CREATE FUNCTION public.encoding_heartbeat(jid uuid, aid uuid, n integer, owner_id uuid, token uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_heartbeat(uuid,uuid,integer,uuid,uuid) FROM PUBLIC;

-- The paired finish (including V18's title-first READY function) rolls back if the job guard rejects it.
CREATE FUNCTION public.encoding_finish_guard() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_finish_guard() FROM PUBLIC;
CREATE TRIGGER encoding_end BEFORE UPDATE OF status ON encoding_jobs
    FOR EACH ROW EXECUTE FUNCTION public.encoding_finish_guard();

CREATE FUNCTION public.encoding_cancel_stopped(jid uuid, aid uuid, n integer, owner_id uuid, token uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_cancel_stopped(uuid,uuid,integer,uuid,uuid) FROM PUBLIC;

-- Keep the V21 version fence for stopped, unpublished optional outputs.
CREATE OR REPLACE FUNCTION public.frame_discardable(job uuid, token uuid) RETURNS boolean
LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT FROM public.image_version_history v JOIN public.encoding_jobs j ON j.id = v.job_id
        WHERE v.version = token AND v.job_id = job AND NOT v.published AND j.status IN ('READY', 'FAILED', 'CANCELLED')
    )
$$;
REVOKE ALL ON FUNCTION public.frame_discardable(uuid, uuid) FROM PUBLIC;

-- V18 allowed workers to claim by directly updating two rows. D31 now requires the typed acquisition.
CREATE OR REPLACE FUNCTION public.guard_encoding_transition() RETURNS trigger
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
    IF OLD.status <> 'PROCESSING' OR NEW.status <> 'FAILED' THEN
        RAISE EXCEPTION 'Invalid worker transition' USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'video_assets' THEN
        NEW.source_streams := nullif(current_setting('vod.failed_source_streams', true), '')::jsonb;
    END IF;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.guard_encoding_transition() FROM PUBLIC;
