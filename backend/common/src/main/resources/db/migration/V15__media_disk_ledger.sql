CREATE TABLE disk_domains (
    name       varchar(32) PRIMARY KEY,
    mode       varchar(16) NOT NULL CHECK (mode IN ('OPEN', 'PAUSED')),
    updated_at timestamptz NOT NULL
);

CREATE TABLE disk_ledger_holders (
    role             varchar(16) PRIMARY KEY CHECK (role IN ('BACKEND', 'WORKER')),
    domain           varchar(32) NOT NULL REFERENCES disk_domains (name),
    incarnation      uuid NOT NULL,
    filesystem_bytes bigint NOT NULL CHECK (filesystem_bytes > 0),
    headroom_bytes   bigint NOT NULL CHECK (headroom_bytes > 0),
    admission_hold   boolean NOT NULL DEFAULT false,
    registered_at    timestamptz NOT NULL
);

CREATE TABLE disk_reservations (
    id                 uuid PRIMARY KEY,
    domain             varchar(32) NOT NULL REFERENCES disk_domains (name),
    kind               varchar(20) NOT NULL
        CHECK (kind IN ('UPLOAD_REQUEST', 'UPLOAD_SESSION', 'ENCODE_JOB', 'SANDBOX_JOB')),
    holder_role        varchar(16) NOT NULL CHECK (holder_role IN ('BACKEND', 'WORKER', 'SESSION')),
    holder_incarnation uuid NOT NULL,
    subject_id         uuid NULL,
    reserved_bytes     bigint NOT NULL CHECK (reserved_bytes > 0),
    materialized_bytes bigint NOT NULL DEFAULT 0
        CHECK (materialized_bytes >= 0 AND materialized_bytes <= reserved_bytes),
    created_at         timestamptz NOT NULL,
    updated_at         timestamptz NOT NULL,
    CHECK ((kind = 'UPLOAD_SESSION') = (holder_role = 'SESSION'))
);

CREATE INDEX ix_disk_reservations_holder ON disk_reservations (holder_role, holder_incarnation);

INSERT INTO disk_domains (name, mode, updated_at) VALUES ('media', 'OPEN', now());

-- ADR-016 D1-D7. All functions run with invoker privileges. Callers lock the media row
-- in a separate statement BEFORE sampling usable space, at READ COMMITTED.
CREATE FUNCTION disk_fence(p_role text, p_owner uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM disk_domains WHERE name = 'media' FOR UPDATE;
    IF NOT EXISTS (SELECT FROM disk_ledger_holders
                   WHERE domain = 'media' AND role = p_role AND incarnation = p_owner) THEN
        RAISE EXCEPTION 'Superseded disk ledger holder' USING ERRCODE = 'P0190';
    END IF;
END
$$;

CREATE FUNCTION disk_register(p_role text, p_owner uuid, capacity bigint, headroom bigint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM disk_domains WHERE name = 'media' FOR UPDATE;
    DELETE FROM disk_reservations r USING disk_ledger_holders h
        WHERE h.role = p_role AND h.incarnation <> p_owner AND r.holder_role = h.role
          AND r.holder_incarnation = h.incarnation AND r.domain = 'media';
    INSERT INTO disk_ledger_holders(role, domain, incarnation, filesystem_bytes, headroom_bytes, registered_at)
    VALUES (p_role, 'media', p_owner, capacity, headroom, now())
    ON CONFLICT (role) DO UPDATE SET incarnation = p_owner, filesystem_bytes = capacity,
        headroom_bytes = headroom, admission_hold = false, registered_at = now()
    WHERE disk_ledger_holders.incarnation <> p_owner;
END
$$;

CREATE FUNCTION disk_reserve(p_role text, p_owner uuid, rid uuid, subject uuid,
                             desired bigint, usable bigint, finalized boolean)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    previous bigint;
    holder disk_ledger_holders%ROWTYPE;
    owed numeric;
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    SELECT * INTO STRICT holder FROM disk_ledger_holders WHERE role = p_role AND incarnation = p_owner;
    SELECT reserved_bytes INTO previous FROM disk_reservations
        WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner
          AND (p_role = 'BACKEND' OR subject_id = subject);
    IF previous IS NULL THEN
        IF (SELECT mode FROM disk_domains WHERE name = 'media') = 'PAUSED' THEN
            IF p_role = 'WORKER' THEN
                UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
            END IF;
            RETURN 'PAUSED';
        END IF;
        IF EXISTS (SELECT FROM disk_ledger_holders WHERE role <> p_role AND admission_hold) THEN
            RETURN 'SHORT';
        END IF;
        IF p_role = 'WORKER' THEN
            UPDATE disk_ledger_holders SET admission_hold = true WHERE role = p_role AND incarnation = p_owner;
        END IF;
    END IF;

    IF desired > coalesce(previous, 0) THEN
        IF EXISTS (SELECT FROM disk_ledger_holders WHERE domain = 'media'
                   AND (filesystem_bytes <> holder.filesystem_bytes OR headroom_bytes <> holder.headroom_bytes)) THEN
            RETURN 'MISMATCH';
        END IF;
        SELECT coalesce(sum(reserved_bytes - materialized_bytes), 0) INTO owed
            FROM disk_reservations WHERE domain = 'media';
        IF usable IS NULL OR usable::numeric - holder.headroom_bytes - owed < desired - coalesce(previous, 0) THEN
            RETURN 'SHORT';
        END IF;
    END IF;

    IF previous IS NULL THEN
        INSERT INTO disk_reservations (id, domain, kind, holder_role, holder_incarnation, subject_id,
                                       reserved_bytes, created_at, updated_at)
        VALUES (rid, 'media', CASE WHEN p_role = 'BACKEND' THEN 'UPLOAD_REQUEST' ELSE 'ENCODE_JOB' END,
                p_role, p_owner, subject, desired, now(), now());
    ELSE
        UPDATE disk_reservations SET reserved_bytes = desired, updated_at = now()
            WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    END IF;
    IF finalized AND p_role = 'WORKER' THEN
        UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
    END IF;
    RETURN 'GRANTED';
END
$$;

CREATE FUNCTION disk_report(p_role text, p_owner uuid, rid uuid, materialized bigint, subject uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    UPDATE disk_reservations SET materialized_bytes = materialized,
        subject_id = coalesce(subject, subject_id), updated_at = now()
        WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing disk reservation';
    END IF;
END
$$;

CREATE FUNCTION disk_release(p_role text, p_owner uuid, rid uuid, clear_hold boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    DELETE FROM disk_reservations WHERE id = rid AND holder_role = p_role AND holder_incarnation = p_owner;
    -- Finalized attempts release asynchronously and never own a subsequent attempt's hold.
    IF p_role = 'WORKER' AND clear_hold THEN
        UPDATE disk_ledger_holders SET admission_hold = false WHERE role = p_role AND incarnation = p_owner;
    END IF;
END
$$;

CREATE FUNCTION disk_reconcile(p_role text, p_owner uuid, live_ids uuid[])
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    PERFORM disk_fence(p_role, p_owner);
    DELETE FROM disk_reservations WHERE holder_role = p_role AND holder_incarnation = p_owner
        AND id <> ALL(live_ids);
END
$$;
