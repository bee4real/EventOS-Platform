-- =============================================================================
-- EventOS HOSTED database setup (Render PostgreSQL 18) — Stage 14 phase 4
-- =============================================================================
-- The hosted counterpart of dev-database-setup.sql: the same two roles, the same schema
-- ownership and the same least-privilege rules, so the migrations behave exactly as they do
-- in development and test (they grant to eventos_analytics_ro by name).
--
-- Differences from development
--   * Render creates the database itself (render.yaml: eventos_prod) and its default user
--     (eventos_admin). That user is NOT a superuser, so this script never reads pg_authid
--     and never creates databases. It needs CREATEROLE: PART 0 checks this first.
--   * Statements that name the database use current_database(), so nothing here has to be
--     edited by hand.
--   * eventos_admin is used for this setup only. The services connect as eventos_app and
--     eventos_analytics_ro; never put eventos_admin's URL in a service's environment.
--
-- How to run (docs/deployment/RUNBOOK.md, step 3)
--   Connected as eventos_admin to eventos_prod, with psql or pgAdmin, one PART at a time.
--   Nothing in this file contains or sets a password. Set them in PART 2 with psql's
--   \password (it prompts without echo and sends only a SCRAM hash) or pgAdmin's dialog.
--
-- Verified so far: syntax only (each statement parsed by PostgreSQL 18 locally). It has
-- NOT been run against a Render database yet; PART 0 and PART 4 are the checks to run there.
-- =============================================================================


-- =============================================================================
-- PART 0: pre-flight (read-only). Expected: current_database eventos_prod; you are the
-- database owner; rolcreaterole = true; server_version 18.x. Stop if any of these differ.
-- =============================================================================
SELECT current_database(), current_user,
       pg_get_userbyid(d.datdba) = current_user AS owns_database,
       r.rolsuper, r.rolcreaterole, r.rolcreatedb,
       current_setting('server_version') AS server_version
FROM pg_database d, pg_roles r
WHERE d.datname = current_database() AND r.rolname = current_user;

-- Expect NO rows: the roles must not exist yet (if they do, see UNDO at the end).
SELECT rolname FROM pg_roles WHERE rolname IN ('eventos_app', 'eventos_analytics_ro');


-- =============================================================================
-- PART 1: roles, created WITHOUT passwords.
-- =============================================================================
CREATE ROLE eventos_app
  LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 20; -- Knex pool max is 10 (src/db/knex.js); room for migrations and CLIs

CREATE ROLE eventos_analytics_ro
  LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 5;

COMMENT ON ROLE eventos_app IS 'EventOS backend and Knex migrations (hosted)';
COMMENT ON ROLE eventos_analytics_ro IS 'EventOS analytics service, read-only (hosted)';


-- =============================================================================
-- PART 2: passwords. NOT SQL: in psql run these two meta-commands and type each password
-- when prompted (or use pgAdmin: Login/Group Roles > Properties > Definition).
--   \password eventos_app
--   \password eventos_analytics_ro
-- Use long random values, different from every other environment, and store them only in
-- the project owner's password manager and in Render's environment settings.
-- =============================================================================


-- =============================================================================
-- PART 3: schema and privileges (connected to eventos_prod as eventos_admin).
-- =============================================================================

-- PostgreSQL 16+: creating a schema owned by another role requires being able to SET ROLE
-- to it. A non-superuser that created the role has ADMIN on it but not SET, so grant SET
-- (without inheriting eventos_app's privileges).
GRANT eventos_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

DO $$
BEGIN
  -- Nobody gets access to this database unless granted below.
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO eventos_app, eventos_analytics_ro',
                 current_database());

  -- Per-role settings that apply only inside this database.
  EXECUTE format('ALTER ROLE eventos_app IN DATABASE %I SET search_path = eventos',
                 current_database());
  EXECUTE format('ALTER ROLE eventos_analytics_ro IN DATABASE %I SET search_path = eventos',
                 current_database());
  EXECUTE format('ALTER ROLE eventos_analytics_ro IN DATABASE %I '
                 'SET default_transaction_read_only = on', current_database());
  EXECUTE format('ALTER ROLE eventos_analytics_ro IN DATABASE %I SET statement_timeout = %L',
                 current_database(), '30s');
END
$$;

-- Don't use the shared `public` schema at all.
REVOKE ALL ON SCHEMA public FROM PUBLIC;

-- Dedicated schema owned by the application role; the Knex migrations (run automatically
-- when the API starts, connected as eventos_app) create every table in it.
CREATE SCHEMA eventos AUTHORIZATION eventos_app;

-- Schema ACL changes must come from the owner; the admin has SET (not INHERIT) on eventos_app.
SET ROLE eventos_app;
REVOKE ALL ON SCHEMA eventos FROM PUBLIC;

-- Analytics may look up objects in the schema; migrations grant SELECT on specific views.
GRANT USAGE ON SCHEMA eventos TO eventos_analytics_ro;
RESET ROLE;


-- =============================================================================
-- PART 4: verification (read-only). The same expectations as dev-database-setup.sql 4.x.
-- =============================================================================

-- 4.1 Roles: can log in; every elevated attribute false; connection limits 20 / 5.
SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
       rolbypassrls, rolconnlimit
FROM pg_roles WHERE rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY rolname;

-- 4.2 Schema `eventos` is owned by eventos_app.
SELECT nspname, pg_get_userbyid(nspowner) AS owner
FROM pg_namespace WHERE nspname IN ('eventos', 'public');

-- 4.3 Privilege matrix. Expected:
--   eventos_app:          db_connect t, db_create_schema f, db_temp f, eventos_usage t,
--                         eventos_create t, public_create f
--   eventos_analytics_ro: db_connect t, db_create_schema f, db_temp f, eventos_usage t,
--                         eventos_create f, public_create f
SELECT r.rolname,
       has_database_privilege(r.rolname, current_database(), 'CONNECT') AS db_connect,
       has_database_privilege(r.rolname, current_database(), 'CREATE')  AS db_create_schema,
       has_database_privilege(r.rolname, current_database(), 'TEMP')    AS db_temp,
       has_schema_privilege(r.rolname, 'eventos', 'USAGE')              AS eventos_usage,
       has_schema_privilege(r.rolname, 'eventos', 'CREATE')             AS eventos_create,
       has_schema_privilege(r.rolname, 'public', 'CREATE')              AS public_create
FROM pg_roles r WHERE r.rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY r.rolname;

-- 4.4 PUBLIC has no access to the database or the two schemas (expect NO rows).
SELECT 'database ' || datname AS object,
       COALESCE(datacl, acldefault('d', datdba))::text AS acl
FROM pg_database
  WHERE datname = current_database()
    AND COALESCE(datacl, acldefault('d', datdba))::text ~ '(^|[{,])='
UNION ALL
SELECT 'schema ' || nspname,
       COALESCE(nspacl, acldefault('n', nspowner))::text
FROM pg_namespace
  WHERE nspname IN ('eventos', 'public')
    AND COALESCE(nspacl, acldefault('n', nspowner))::text ~ '(^|[{,])=';

-- 4.5 Per-database role settings (search_path; analytics read-only and statement timeout).
SELECT r.rolname, s.setconfig
FROM pg_db_role_setting s
JOIN pg_roles r ON r.oid = s.setrole
JOIN pg_database d ON d.oid = s.setdatabase
WHERE d.datname = current_database() ORDER BY r.rolname;

-- 4.6 Passwords are hashed with SCRAM (expect scram-sha-256). Then test each role by
-- connecting with its own credentials; a password that was never set cannot log in.
SHOW password_encryption;


-- =============================================================================
-- AFTER THE FIRST DEPLOY (runbook step 6): the migrations have created the tables and the
-- analytics grants. As eventos_admin, confirm what the read-only role can read: expect
-- exactly 8 rows, the seven analytics_* views (relkind v) and the analytics_reports table
-- (relkind r), and nothing else (checked against the local test database, 2026-11-14).
-- =============================================================================
-- SELECT c.relname, c.relkind
--   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--  WHERE n.nspname = 'eventos' AND c.relkind IN ('r', 'v', 'm', 'p')
--    AND has_table_privilege('eventos_analytics_ro', c.oid, 'SELECT')
--  ORDER BY c.relname;


-- =============================================================================
-- UNDO (only before any real data exists). This DELETES every EventOS table.
-- =============================================================================
-- SET ROLE eventos_app;
-- DROP SCHEMA IF EXISTS eventos CASCADE;
-- RESET ROLE;
-- REVOKE eventos_app FROM CURRENT_USER;
-- DROP ROLE IF EXISTS eventos_analytics_ro;
-- DROP ROLE IF EXISTS eventos_app;
