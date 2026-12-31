-- D32–D33: the runtime worker updates the asset and then the job in the same transaction.
-- Checking both at commit also rejects an isolated write even when its caller holds a valid token.
CREATE FUNCTION public.encoding_failed_pair() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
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
REVOKE ALL ON FUNCTION public.encoding_failed_pair() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER encoding_failed_asset AFTER UPDATE OF status ON public.video_assets
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.status='PROCESSING' AND NEW.status='FAILED') EXECUTE FUNCTION public.encoding_failed_pair();
CREATE CONSTRAINT TRIGGER encoding_failed_job AFTER UPDATE OF status ON public.encoding_jobs
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN (OLD.status='PROCESSING' AND NEW.status='FAILED') EXECUTE FUNCTION public.encoding_failed_pair();
