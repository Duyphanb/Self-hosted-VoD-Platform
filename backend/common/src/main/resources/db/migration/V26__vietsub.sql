-- ADR-019. Keep current_episode_assets as the raw READY winner for admin reads.
CREATE TABLE subtitle_sets (
    asset_id uuid PRIMARY KEY REFERENCES video_assets,
    revision bigint NOT NULL CHECK (revision >= 0)
);
CREATE TABLE subtitle_tracks (
    id uuid PRIMARY KEY,
    asset_id uuid NOT NULL REFERENCES subtitle_sets,
    language text NOT NULL CHECK (language = 'vi'),
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
    is_default boolean NOT NULL,
    forced boolean NOT NULL CHECK (NOT (forced AND is_default)),
    source_format text NOT NULL CHECK (source_format IN ('SRT','VTT')),
    rights_note text NOT NULL CHECK (length(rights_note) BETWEEN 1 AND 512),
    uploader uuid NOT NULL REFERENCES users,
    uploaded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    origin text NOT NULL DEFAULT 'OWN' CHECK (origin IN ('OWN','CARRIED')),
    original_track uuid,
    CHECK ((origin='CARRIED') = (original_track IS NOT NULL)),
    end_ms bigint NOT NULL CHECK (end_ms BETWEEN 1 AND 43200000),
    byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 2097152),
    digest bytea NOT NULL CHECK (length(digest)=32),
    UNIQUE(asset_id,language,forced),
    UNIQUE(id,byte_length,digest)
);
CREATE UNIQUE INDEX subtitle_default ON subtitle_tracks(asset_id) WHERE is_default;
CREATE UNIQUE INDEX subtitle_forced ON subtitle_tracks(asset_id) WHERE forced;
CREATE TABLE subtitle_payloads (
    id uuid PRIMARY KEY,
    body bytea NOT NULL,
    byte_length integer GENERATED ALWAYS AS (length(body)) STORED,
    digest bytea GENERATED ALWAYS AS (sha256(body)) STORED,
    FOREIGN KEY (id,byte_length,digest) REFERENCES subtitle_tracks(id,byte_length,digest) ON DELETE CASCADE
);
CREATE TABLE vietsub_history (
    asset_id uuid NOT NULL REFERENCES video_assets,
    revision bigint NOT NULL CHECK (revision > 0),
    episode_id uuid NOT NULL REFERENCES episodes,
    attempt text NOT NULL,
    set_revision bigint NOT NULL CHECK (set_revision >= 0),
    status text NOT NULL CHECK (status IN ('PENDING','APPROVED','REVOKED')),
    mode text CHECK (mode IN ('HARD','SIDECAR')),
    evidence jsonb,
    reason text,
    digests jsonb NOT NULL,
    reviewer uuid NOT NULL REFERENCES users,
    decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(asset_id,revision)
);
CREATE VIEW vietsub_reviews AS SELECT DISTINCT ON (asset_id) *
    FROM vietsub_history ORDER BY asset_id,revision DESC;

CREATE VIEW subtitle_integrity AS
SELECT t.asset_id, count(*) AS tracks, bool_or(NOT t.forced) AS dialogue,
       bool_and(p.id IS NOT NULL) AS intact,
       jsonb_object_agg(t.id,encode(t.digest,'hex')) AS digests
FROM subtitle_tracks t LEFT JOIN subtitle_payloads p ON p.id=t.id GROUP BY t.asset_id;

CREATE VIEW released_episode_assets AS
SELECT c.* FROM current_episode_assets c JOIN video_assets a ON a.id=c.asset_id
JOIN vietsub_reviews r ON r.asset_id=a.id AND r.episode_id=c.episode_id
JOIN subtitle_sets s ON s.asset_id=a.id AND s.revision=r.set_revision
LEFT JOIN subtitle_integrity i ON i.asset_id=a.id
WHERE r.status='APPROVED' AND a.hls_master_object_key='video-assets/'||a.id||'/attempt-'||r.attempt||'/master.m3u8'
AND r.digests=coalesce(i.digests,'{}'::jsonb)
AND ((r.mode='HARD' AND i.asset_id IS NULL) OR (r.mode='SIDECAR' AND i.dialogue AND i.intact));

-- Tie admission lifetime to the existing cancellation, restart and reconciliation protocol.
CREATE TABLE video_admissions (
    reservation_id uuid PRIMARY KEY REFERENCES disk_reservations ON DELETE CASCADE,
    episode_id uuid NOT NULL REFERENCES episodes
);
CREATE INDEX video_admissions_episode ON video_admissions(episode_id);

CREATE FUNCTION check_vietsub_release() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent uuid;
BEGIN
    IF TG_TABLE_NAME='titles' THEN parent := NEW.id; ELSE parent := NEW.title_id; END IF;
    PERFORM FROM episodes WHERE title_id=parent ORDER BY id FOR NO KEY UPDATE;
    IF EXISTS (
        SELECT FROM titles t JOIN episodes e ON e.title_id=t.id
        LEFT JOIN released_episode_assets a ON a.episode_id=e.id
        WHERE t.id=parent AND t.status='PUBLISHED' AND e.status='PUBLISHED' AND (
            a.asset_id IS NULL OR EXISTS (SELECT FROM video_admissions WHERE episode_id=e.id)
            OR EXISTS (SELECT FROM video_assets WHERE episode_id=e.id AND status IN ('UPLOADED','QUEUED','PROCESSING'))
        )
    ) THEN RAISE EXCEPTION 'VIETSUB_REQUIRED' USING ERRCODE='P0247'; END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER title_vietsub AFTER INSERT OR UPDATE OF status,content_type ON titles
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='PUBLISHED')
    EXECUTE FUNCTION check_vietsub_release();
CREATE CONSTRAINT TRIGGER episode_vietsub AFTER INSERT OR UPDATE OF status,title_id ON episodes
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='PUBLISHED')
    EXECUTE FUNCTION check_vietsub_release();


CREATE OR REPLACE VIEW viewer_image_variants AS
SELECT t.id AS owner_id, v.kind, v.version, v.variant, v.width, v.height, v.byte_length, v.sha256, v.object_key
FROM titles t JOIN title_image_sets s ON s.title_id = t.id
JOIN title_image_variants v ON v.version = s.version
WHERE t.status = 'PUBLISHED' AND s.is_current
UNION ALL
SELECT e.id, 'frame', v.version, v.variant, v.width, v.height, v.byte_length, v.sha256, v.object_key
FROM episodes e JOIN titles t ON t.id = e.title_id
JOIN released_episode_assets c ON c.episode_id = e.id
JOIN video_assets a ON a.id = c.asset_id
JOIN asset_frame_variants v ON v.video_asset_id = a.id
    AND a.hls_master_object_key = 'video-assets/' || a.id || '/attempt-' || v.attempt || '/master.m3u8'
WHERE e.status = 'PUBLISHED' AND t.status = 'PUBLISHED';
