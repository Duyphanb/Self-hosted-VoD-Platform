-- Activation metadata is maintained by JDBC in production, outside the ORM's metadata updates.
ALTER TABLE episodes ADD COLUMN active_video_asset_id uuid;
ALTER TABLE episodes ADD COLUMN activation_generation bigint NOT NULL DEFAULT 0;
ALTER TABLE video_assets ADD COLUMN source_streams json;
ALTER TABLE video_assets ADD COLUMN timeline_id uuid;
ALTER TABLE video_assets ADD COLUMN retired_at timestamp with time zone;
CREATE VIEW current_episode_assets AS
SELECT e.id AS episode_id, a.id AS asset_id, a.duration_seconds
FROM episodes e JOIN video_assets a ON e.id=a.episode_id AND e.active_video_asset_id=a.id
WHERE a.status='READY' AND a.retired_at IS NULL AND a.timeline_id IS NOT NULL;
-- The PostgreSQL suite covers QA, rights and attempt integrity.
CREATE VIEW released_episode_assets AS SELECT * FROM current_episode_assets;
