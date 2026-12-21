-- Request bindings survive archive, cleanup and manual object purge.
CREATE TABLE public.image_jobs (
    id uuid PRIMARY KEY,
    request_key uuid UNIQUE NOT NULL,
    admin_id uuid NOT NULL REFERENCES public.users,
    title_id uuid NOT NULL REFERENCES public.titles,
    kind text NOT NULL CHECK (kind IN ('poster','backdrop')),
    state text NOT NULL CHECK (state IN ('STAGING','QUEUED','PROCESSING','SUCCEEDED','FAILED')),
    staged_key text GENERATED ALWAYS AS ('staging/title-images/' || id::text || '/source') STORED UNIQUE,
    upload_reservation_id uuid NOT NULL UNIQUE,
    writer_incarnation uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    queued_at timestamptz,
    byte_length integer CHECK (byte_length BETWEEN 1 AND 8388608),
    sha256 bytea CHECK (octet_length(sha256) = 32),
    media_type text CHECK (media_type IN ('image/jpeg','image/png','image/webp')),
    failure_code text,
    cleanup_pending boolean NOT NULL DEFAULT false,
    worker_incarnation uuid,
    sandbox_reservation_id uuid,
    fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
    exchange_id uuid UNIQUE,
    retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 1),
    retry_after timestamptz,
    CHECK ((state = 'FAILED') = (failure_code IS NOT NULL)),
    CHECK (NOT cleanup_pending OR state IN ('FAILED','SUCCEEDED')),
    CHECK (state IN ('STAGING','FAILED') OR
           (byte_length IS NOT NULL AND sha256 IS NOT NULL AND media_type IS NOT NULL AND queued_at IS NOT NULL)),
    CHECK (state <> 'PROCESSING' OR
           (worker_incarnation IS NOT NULL AND sandbox_reservation_id IS NOT NULL AND fence > 0))
);
CREATE UNIQUE INDEX image_job_in_flight ON public.image_jobs(title_id,kind)
    WHERE state IN ('STAGING','QUEUED','PROCESSING');
CREATE INDEX image_queue ON public.image_jobs(queued_at,id) WHERE state='QUEUED';
CREATE INDEX image_pending ON public.image_jobs(created_at,id)
    WHERE state IN ('STAGING','QUEUED','PROCESSING') OR cleanup_pending;
