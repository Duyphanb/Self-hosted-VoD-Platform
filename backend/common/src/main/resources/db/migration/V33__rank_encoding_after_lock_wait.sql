-- D29–D30: dispatch and claim can wait for the gate past a promotion boundary.
-- Read the clock once per ranking, after the caller has acquired its locks.
CREATE OR REPLACE VIEW public.encoding_waiting AS
WITH tick AS MATERIALIZED (SELECT clock_timestamp() AS at_time), wait AS (
    SELECT j.id, j.video_asset_id, j.attempt, j.queued_at, j.base_priority, j.held, c.aging_seconds,
           j.eligible_ms + CASE WHEN j.held THEN 0 ELSE
               greatest(0,public.encoding_elapsed(c,tick.at_time)-j.eligible_since) END AS waited
    FROM public.encoding_jobs j JOIN public.video_assets a ON j.video_asset_id=a.id
    CROSS JOIN public.encoding_queue_control c CROSS JOIN tick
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
