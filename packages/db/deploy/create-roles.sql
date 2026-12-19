-- Create the three Open Syndicator roles on a production Postgres (16 or newer). See
-- docs/DEPLOYMENT.md. The development equivalent is packages/db/docker/init/01-roles.sql.
--
-- Run once, with psql, as your provider's admin user, connected to the (empty) database the app
-- will use:
--
--   psql "postgres://ADMIN:PASSWORD@HOST:5432/open_syndicator?sslmode=require" \
--     -v owner_password="$(openssl rand -hex 24)" -v app_password="$(openssl rand -hex 24)" \
--     -f packages/db/deploy/create-roles.sql
--
-- (Keep the two passwords: they go into DATABASE_OWNER_URL and DATABASE_URL.)
--
--   os_owner   LOGIN. Runs migrations and owns every table, so it is the only role that can change
--              schema or policies. pg-boss (the worker's job queue) also uses it for its schema.
--   os_app     LOGIN. The API and worker connect as it. It owns nothing, so FORCE ROW LEVEL
--              SECURITY applies and it cannot bypass tenant isolation.
--   os_definer NOLOGIN, BYPASSRLS. Owns the few SECURITY DEFINER functions that must work before
--              a tenant context exists (org bootstrap and lookup, invitation acceptance, worker job
--              discovery). Without BYPASSRLS those functions silently see no rows.
--
-- The admin user needs CREATEROLE, and to create a BYPASSRLS role it must be a superuser or (on
-- Postgres 16+) have BYPASSRLS itself. The check at the end fails loudly if that did not work.

\set ON_ERROR_STOP on
-- All or nothing: a failure part-way leaves no half-created roles behind.
BEGIN;

CREATE ROLE os_owner LOGIN PASSWORD :'owner_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE os_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE os_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;

-- Migrations run `ALTER FUNCTION ... OWNER TO os_definer` (needs SET) and later replace those
-- functions with CREATE OR REPLACE (needs the owner's privileges, so INHERIT). os_definer's table
-- grants are a subset of what os_owner already has as table owner, and BYPASSRLS, a role
-- attribute, is never inherited.
GRANT os_definer TO os_owner WITH INHERIT TRUE, SET TRUE;

-- os_owner creates the tables in public and pg-boss creates its own schema.
SELECT format('GRANT CREATE, CONNECT ON DATABASE %I TO os_owner, os_app', current_database()) \gexec
GRANT USAGE, CREATE ON SCHEMA public TO os_owner;
GRANT USAGE ON SCHEMA public TO os_app;
-- `ALTER FUNCTION ... OWNER TO os_definer` also requires the new owner to have CREATE on the
-- function's schema. (Development hides this because os_owner is a superuser there.)
GRANT USAGE, CREATE ON SCHEMA public TO os_definer;

DO $$
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'os_definer') THEN
    RAISE EXCEPTION 'os_definer was created without BYPASSRLS; see docs/DEPLOYMENT.md';
  END IF;
  IF (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = 'os_app') THEN
    RAISE EXCEPTION 'os_app must not be a superuser or have BYPASSRLS';
  END IF;
END $$;

COMMIT;

SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
  FROM pg_roles WHERE rolname IN ('os_owner', 'os_app', 'os_definer') ORDER BY rolname;
