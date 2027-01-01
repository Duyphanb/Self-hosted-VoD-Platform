-- ADR-013 D4. Zero is the initial observation, not a count of earlier edits.
SET LOCAL lock_timeout = '5s';
ALTER TABLE franchises
    ADD COLUMN edit_version bigint NOT NULL DEFAULT 0 CHECK (edit_version >= 0),
    ADD COLUMN title_order_version bigint NOT NULL DEFAULT 0 CHECK (title_order_version >= 0);
ALTER TABLE titles
    ADD COLUMN edit_version bigint NOT NULL DEFAULT 0 CHECK (edit_version >= 0),
    ADD COLUMN episode_order_version bigint NOT NULL DEFAULT 0 CHECK (episode_order_version >= 0);
ALTER TABLE episodes ADD COLUMN edit_version bigint NOT NULL DEFAULT 0 CHECK (edit_version >= 0);
ALTER TABLE genres ADD COLUMN edit_version bigint NOT NULL DEFAULT 0 CHECK (edit_version >= 0);
ALTER TABLE people ADD COLUMN edit_version bigint NOT NULL DEFAULT 0 CHECK (edit_version >= 0);

-- Preserve V27's integrity checks. A withdrawal also invalidates a previously opened edit form.
CREATE OR REPLACE FUNCTION reconcile_subtitle_loss() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target uuid;
    parent uuid;
    child uuid;
    film boolean;
    decision vietsub_history%ROWTYPE;
BEGIN
    IF TG_TABLE_NAME='subtitle_tracks' THEN target := OLD.asset_id;
    ELSE SELECT asset_id INTO target FROM subtitle_tracks WHERE id=OLD.id;
    END IF;
    IF target IS NULL THEN RETURN NULL; END IF;
    SELECT e.title_id,e.id INTO parent,child FROM episodes e JOIN video_assets a ON a.episode_id=e.id
    WHERE a.id=target;
    SELECT content_type='MOVIE' INTO film FROM titles WHERE id=parent FOR UPDATE;
    PERFORM FROM episodes WHERE id=child FOR UPDATE;
    PERFORM FROM video_assets WHERE id=target FOR UPDATE;
    PERFORM FROM subtitle_sets WHERE asset_id=target FOR UPDATE;
    SELECT * INTO decision FROM vietsub_reviews WHERE asset_id=target;
    IF NOT FOUND OR decision.status<>'APPROVED' OR decision.mode<>'SIDECAR'
        OR EXISTS (SELECT FROM subtitle_integrity WHERE asset_id=target AND intact AND digests=decision.digests)
    THEN RETURN NULL; END IF;
    INSERT INTO vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,reason,digests)
    VALUES(target,decision.revision+1,child,decision.attempt,decision.set_revision,'REVOKED',
           'PAYLOAD_INTEGRITY',decision.digests);
    IF EXISTS (SELECT FROM current_episode_assets WHERE asset_id=target) THEN
        IF film THEN UPDATE titles SET status='DRAFT',updated_at=now(),edit_version=edit_version+1 WHERE id=parent AND status='PUBLISHED';
        ELSE UPDATE episodes SET status='DRAFT',updated_at=now(),edit_version=edit_version+1 WHERE id=child AND status='PUBLISHED';
        END IF;
    END IF;
    RETURN NULL;
END $$;
