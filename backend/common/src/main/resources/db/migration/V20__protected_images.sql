-- ADR-020 D2/D3. Only the migration owner can provision fixtures in PR1.
CREATE TABLE title_image_sets (
    version uuid PRIMARY KEY,
    title_id uuid NOT NULL REFERENCES titles,
    kind text NOT NULL CHECK (kind IN ('poster', 'backdrop')),
    is_current boolean NOT NULL,
    published_at timestamptz NOT NULL,
    superseded_at timestamptz,
    purged_at timestamptz,
    selected text[] NOT NULL,
    UNIQUE(version, title_id, kind),
    CHECK (is_current = (superseded_at IS NULL)),
    CHECK (superseded_at >= published_at),
    CHECK (purged_at IS NULL OR (NOT is_current AND purged_at >= superseded_at)),
    CHECK ((CASE kind WHEN 'poster' THEN 'p192' ELSE 'w320' END) = ANY(selected))
);
CREATE UNIQUE INDEX one_current_title_image ON title_image_sets(title_id, kind) WHERE is_current;

CREATE TABLE asset_frame_sets (
    version uuid PRIMARY KEY,
    video_asset_id uuid NOT NULL,
    attempt integer NOT NULL,
    segment integer NOT NULL CHECK (segment >= 0),
    anchor_pts bigint NOT NULL,
    frame_pts bigint NOT NULL,
    time_base_num integer NOT NULL CHECK (time_base_num > 0),
    time_base_den integer NOT NULL CHECK (time_base_den > 0),
    requested_us bigint NOT NULL CHECK (requested_us >= 0),
    actual_us bigint NOT NULL CHECK (actual_us >= 0),
    algorithm text NOT NULL CHECK (btrim(algorithm) <> ''),
    selected text[] NOT NULL CHECK ('w320' = ANY(selected)),
    FOREIGN KEY (video_asset_id, attempt) REFERENCES encoding_jobs(video_asset_id, attempt),
    UNIQUE(video_asset_id, attempt),
    UNIQUE(version, video_asset_id, attempt)
);

CREATE TABLE title_image_variants (
    version uuid NOT NULL,
    title_id uuid NOT NULL,
    kind text NOT NULL,
    variant text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    byte_length integer NOT NULL CHECK (byte_length > 0),
    sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
    object_key text GENERATED ALWAYS AS
        ('titles/' || title_id::text || '/' || kind || '/' || version::text || '/' || variant || '.webp') STORED UNIQUE,
    PRIMARY KEY(version, variant),
    FOREIGN KEY (version, title_id, kind) REFERENCES title_image_sets(version, title_id, kind),
    CHECK (CASE WHEN kind = 'poster' THEN
        (variant = 'p192' AND width = 192 AND height = 288 AND byte_length <= 36*1024) OR
        (variant = 'p384' AND width = 384 AND height = 576 AND byte_length <= 80*1024) OR
        (variant = 'p576' AND width = 576 AND height = 864 AND byte_length <= 144*1024)
    ELSE
        (variant = 'w320' AND width = 320 AND height = 180 AND byte_length <= 40*1024) OR
        (variant = 'w640' AND width = 640 AND height = 360 AND byte_length <= 100*1024) OR
        (variant = 'w960' AND width = 960 AND height = 540 AND byte_length <= 180*1024) OR
        (variant = 'w1440' AND width = 1440 AND height = 810 AND byte_length <= 300*1024) OR
        (variant = 'w1920' AND width = 1920 AND height = 1080 AND byte_length <= 450*1024)
    END)
);

CREATE TABLE asset_frame_variants (
    version uuid NOT NULL,
    video_asset_id uuid NOT NULL,
    attempt integer NOT NULL,
    variant text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    byte_length integer NOT NULL CHECK (byte_length > 0),
    sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
    object_key text GENERATED ALWAYS AS
        ('video-assets/' || video_asset_id::text || '/attempt-' || attempt::text || '/frames/' || version::text ||
         '/' || variant || '.webp') STORED UNIQUE,
    PRIMARY KEY(version, variant),
    FOREIGN KEY (version, video_asset_id, attempt) REFERENCES asset_frame_sets(version, video_asset_id, attempt),
    CHECK (
        (variant = 'w320' AND width = 320 AND height = 180 AND byte_length <= 40*1024) OR
        (variant = 'w640' AND width = 640 AND height = 360 AND byte_length <= 100*1024) OR
        (variant = 'w960' AND width = 960 AND height = 540 AND byte_length <= 180*1024)
    )
);

-- Defer until publication commits. Each selected array is a set, independent of insertion order.
CREATE FUNCTION check_image_selection() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    chosen text[];
    actual text[];
    target uuid := coalesce(NEW.version, OLD.version);
BEGIN
    -- Never move a variant between sets or mutate a published digest in place.
    IF TG_OP = 'UPDATE' THEN
        IF TG_TABLE_NAME <> 'title_image_sets' THEN
            RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
        END IF;
        IF (to_jsonb(NEW) - ARRAY['is_current','superseded_at','purged_at']) IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['is_current','superseded_at','purged_at']) OR
           (NOT OLD.is_current AND NEW.is_current) OR
           (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) OR
           (OLD.purged_at IS NOT NULL AND NEW.purged_at IS DISTINCT FROM OLD.purged_at) THEN
            RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
        END IF;
    END IF;
    IF TG_TABLE_NAME LIKE 'title%' THEN
        SELECT selected INTO chosen FROM public.title_image_sets WHERE version = target;
        SELECT array_agg(variant ORDER BY variant) INTO actual FROM public.title_image_variants WHERE version = target;
    ELSE
        SELECT selected INTO chosen FROM public.asset_frame_sets WHERE version = target;
        SELECT array_agg(variant ORDER BY variant) INTO actual FROM public.asset_frame_variants WHERE version = target;
    END IF;
    -- Checking only the final IDs would allow DELETE + INSERT to replace bytes under a live version.
    IF TG_OP = 'DELETE' AND chosen IS NOT NULL THEN
        RAISE EXCEPTION 'Immutable image version' USING ERRCODE = '23514';
    END IF;
    IF chosen IS NOT NULL AND actual IS DISTINCT FROM ARRAY(SELECT unnest(chosen) ORDER BY 1) THEN
        RAISE EXCEPTION 'Incomplete image set' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION check_image_selection() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER title_selection AFTER INSERT OR UPDATE ON title_image_sets
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_image_selection();
CREATE CONSTRAINT TRIGGER frame_selection AFTER INSERT OR UPDATE ON asset_frame_sets
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_image_selection();
CREATE CONSTRAINT TRIGGER title_completeness AFTER INSERT OR UPDATE OR DELETE ON title_image_variants
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_image_selection();
CREATE CONSTRAINT TRIGGER frame_completeness AFTER INSERT OR UPDATE OR DELETE ON asset_frame_variants
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_image_selection();

CREATE VIEW viewer_image_variants AS
SELECT t.id AS owner_id, v.kind, v.version, v.variant, v.width, v.height, v.byte_length, v.sha256, v.object_key
FROM titles t JOIN title_image_sets s ON s.title_id = t.id
JOIN title_image_variants v ON v.version = s.version
WHERE t.status = 'PUBLISHED' AND s.is_current
UNION ALL
SELECT e.id, 'frame', v.version, v.variant, v.width, v.height, v.byte_length, v.sha256, v.object_key
FROM episodes e JOIN titles t ON t.id = e.title_id
JOIN current_episode_assets c ON c.episode_id = e.id
JOIN video_assets a ON a.id = c.asset_id
JOIN asset_frame_variants v ON v.video_asset_id = a.id
    AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || v.attempt || '/master.m3u8'
WHERE e.status = 'PUBLISHED' AND t.status = 'PUBLISHED';
