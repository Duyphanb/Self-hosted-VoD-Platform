-- ADR-020 D5. Callers acquire the media lock before sampling usable space.
CREATE FUNCTION public.disk_reserve_sandbox(p_owner uuid, rid uuid, job uuid, desired bigint, usable bigint)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    holder public.disk_ledger_holders%ROWTYPE;
    existing public.disk_reservations%ROWTYPE;
    owed numeric;
BEGIN
    PERFORM public.disk_fence('WORKER', p_owner);
    IF rid IS NULL OR job IS NULL OR desired IS NULL OR desired <= 0 THEN
        RAISE EXCEPTION 'Invalid sandbox reservation' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO existing FROM public.disk_reservations WHERE id = rid;
    IF FOUND THEN
        IF existing.domain = 'media' AND existing.kind = 'SANDBOX_JOB'
            AND existing.holder_role = 'WORKER' AND existing.holder_incarnation = p_owner
            AND existing.subject_id = job AND existing.reserved_bytes = desired THEN
            RETURN 'GRANTED';
        END IF;
        RAISE EXCEPTION 'Conflicting sandbox reservation' USING ERRCODE = '23505';
    END IF;

    IF (SELECT mode FROM public.disk_domains WHERE name = 'media') = 'PAUSED' THEN
        RETURN 'PAUSED';
    END IF;
    IF EXISTS (SELECT FROM public.disk_ledger_holders WHERE domain = 'media' AND admission_hold) THEN
        RETURN 'SHORT';
    END IF;
    SELECT * INTO STRICT holder FROM public.disk_ledger_holders WHERE role = 'WORKER' AND incarnation = p_owner;
    IF EXISTS (SELECT FROM public.disk_ledger_holders WHERE domain = 'media'
               AND (filesystem_bytes <> holder.filesystem_bytes OR headroom_bytes <> holder.headroom_bytes)) THEN
        RETURN 'MISMATCH';
    END IF;
    SELECT coalesce(sum(reserved_bytes - materialized_bytes), 0) INTO owed
        FROM public.disk_reservations WHERE domain = 'media';
    IF usable IS NULL OR usable::numeric - holder.headroom_bytes - owed < desired THEN
        RETURN 'SHORT';
    END IF;

    INSERT INTO public.disk_reservations (id, domain, kind, holder_role, holder_incarnation, subject_id,
        reserved_bytes, created_at, updated_at)
    VALUES (rid, 'media', 'SANDBOX_JOB', 'WORKER', p_owner, job, desired, now(), now());
    RETURN 'GRANTED';
END
$$;

CREATE FUNCTION public.disk_release_sandbox(p_owner uuid, rid uuid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM public.disk_fence('WORKER', p_owner);
    DELETE FROM public.disk_reservations WHERE id = rid AND domain = 'media' AND kind = 'SANDBOX_JOB'
        AND holder_role = 'WORKER' AND holder_incarnation = p_owner;
END
$$;

REVOKE ALL ON FUNCTION public.disk_reserve_sandbox(uuid, uuid, uuid, bigint, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.disk_release_sandbox(uuid, uuid) FROM PUBLIC;
