-- Runtime role used by the API and worker. It does not own any table, so FORCE ROW LEVEL SECURITY
-- applies to it and it cannot alter policies (spec PLT-01 Sec).
CREATE ROLE os_app LOGIN PASSWORD 'os_app_dev_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE open_syndicator_test OWNER os_owner;
-- Owner of the few SECURITY DEFINER functions that must work before a tenant context exists
-- (org bootstrap, org resolution by host). Cannot log in.
CREATE ROLE os_definer NOLOGIN BYPASSRLS;
