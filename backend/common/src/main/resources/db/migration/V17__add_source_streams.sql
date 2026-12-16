-- ADR-016 D9/D11. Existing assets have no inventory. Existing table grants cover the new column.
ALTER TABLE video_assets ADD COLUMN source_streams jsonb;

ALTER TABLE video_assets ADD CONSTRAINT ck_video_assets_source_streams CHECK (
    source_streams IS NULL OR CASE WHEN jsonb_typeof(source_streams) = 'array'
        THEN jsonb_array_length(source_streams) <= 32 ELSE false END
);
