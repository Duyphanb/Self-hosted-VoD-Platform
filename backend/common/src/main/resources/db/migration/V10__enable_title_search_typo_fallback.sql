-- Compose installs this as the bootstrap superuser before the restricted Flyway owner connects.
-- A disposable superuser-run migration can install it here directly.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT FROM pg_extension extension
        JOIN pg_namespace namespace ON namespace.oid = extension.extnamespace
        WHERE extension.extname = 'pg_trgm' AND extension.extversion = '1.6' AND namespace.nspname = 'public'
    ) THEN
        RAISE EXCEPTION 'pg_trgm 1.6 must be installed in public';
    END IF;
END $$;
