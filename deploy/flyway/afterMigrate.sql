-- #106 Flyway SQL callback, mounted only by Compose. Flyway runs it as the schema
-- owner after every migrate, including runs with nothing pending, and it resets
-- the application roles to exactly these table privileges: the backend has DML
-- on application tables except the domain mode, the worker reads and updates the encoding job and
-- video asset rows (ADR-010 claim, finish and startup recovery), and both use the disk ledger. Neither
-- touches the migration history. deploy/postgres-init.sh creates the roles and
-- validates their names, and Compose passes them as Flyway placeholders.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${backend_role}", "${worker_role}";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "${backend_role}", "${worker_role}";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${backend_role}";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${backend_role}";
REVOKE ALL ON TABLE "${flyway:table}" FROM "${backend_role}";
GRANT SELECT, UPDATE ON TABLE encoding_jobs, video_assets TO "${worker_role}";
DO $grants$
BEGIN
    IF to_regclass('public.disk_domains') IS NOT NULL THEN
        REVOKE INSERT, DELETE, UPDATE ON disk_domains FROM "${backend_role}";
        GRANT SELECT, UPDATE (updated_at) ON disk_domains TO "${backend_role}", "${worker_role}";
        GRANT SELECT, INSERT, UPDATE ON disk_ledger_holders TO "${worker_role}";
        GRANT SELECT, INSERT, UPDATE, DELETE ON disk_reservations TO "${worker_role}";
    END IF;
END
$grants$;
