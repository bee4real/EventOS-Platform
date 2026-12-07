-- =============================================================================
-- EventOS development database setup (PostgreSQL 18)
-- =============================================================================
-- Run MANUALLY in pgAdmin as the `postgres` superuser, one PART at a time.
-- Nothing in this file contains or sets a real password.
--
-- What it creates
--   database  eventos_dev           UTF-8, owned by postgres
--   schema    eventos               owned by eventos_app; all EventOS tables live here
--   role      eventos_app           application + Knex migrations: full control of
--                                   schema `eventos` only; not a superuser
--   role      eventos_analytics_ro  analytics service: read-only; it gets SELECT only on
--                                   the tables later migrations grant explicitly (DB-13)
--
-- Least privilege
--   * Neither role is SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS.
--   * PUBLIC loses access to eventos_dev and its `public` schema.
--   * eventos_app owns only the `eventos` schema, which is enough to create, alter and drop
--     tables in migrations. It does not own the database.
--   * eventos_analytics_ro can connect and see the schema, but cannot read any table
--     until a reviewed migration grants SELECT on specific tables or views. That keeps
--     password hashes and session data out of reach. Its sessions are read-only by default.
--
-- Order
--   PART 1  (Query Tool on database `postgres`)      create the two roles
--   PART 2  (Query Tool on database `postgres`)      create the database; run ALONE
--   ---     (pgAdmin dialog)                        set both role passwords
--   PART 3  (Query Tool on database `eventos_dev`)   schema, privileges, role settings
--   PART 4  (Query Tool on database `eventos_dev`)   verification queries (read-only)
--   PART 5  (`postgres`, then `eventos_test`)        separate test database (optional)
-- =============================================================================


-- =============================================================================
-- PART 1: roles (connected to database `postgres`, as `postgres`)
-- Created WITHOUT passwords; set them afterwards in pgAdmin (see instructions)
-- so the passwords never appear in this file or in the Query Tool history.
-- =============================================================================
CREATE ROLE eventos_app
  LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 20;

CREATE ROLE eventos_analytics_ro
  LOGIN
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 5;

COMMENT ON ROLE eventos_app IS 'EventOS backend and Knex migrations (development)';
COMMENT ON ROLE eventos_analytics_ro IS 'EventOS analytics service, read-only (development)';


-- =============================================================================
-- PART 2: database (connected to `postgres`). Select and run THIS STATEMENT ALONE:
-- CREATE DATABASE cannot run inside a multi-statement batch.
-- =============================================================================
CREATE DATABASE eventos_dev
  WITH OWNER = postgres
       ENCODING = 'UTF8'
       TEMPLATE = template0
       CONNECTION LIMIT = 30;


-- =============================================================================
-- PART 3: schema and privileges. Open a NEW Query Tool on database `eventos_dev`.
-- =============================================================================

-- Nobody gets access to this database unless granted below.
REVOKE ALL ON DATABASE eventos_dev FROM PUBLIC;
GRANT CONNECT ON DATABASE eventos_dev TO eventos_app;
GRANT CONNECT ON DATABASE eventos_dev TO eventos_analytics_ro;

-- Don't use the shared `public` schema at all.
REVOKE ALL ON SCHEMA public FROM PUBLIC;

-- Dedicated schema owned by the application role. Ownership is what lets Knex migrations
-- create, alter and drop tables, indexes, constraints and sequences here, and nowhere else.
CREATE SCHEMA eventos AUTHORIZATION eventos_app;
REVOKE ALL ON SCHEMA eventos FROM PUBLIC;

-- Analytics may look up objects in the schema, but has no table access yet.
-- Later migrations (run as eventos_app, the table owner) grant SELECT on specific
-- tables or views, e.g.:  GRANT SELECT ON eventos.check_ins TO eventos_analytics_ro;
GRANT USAGE ON SCHEMA eventos TO eventos_analytics_ro;

-- Per-role settings that apply only inside eventos_dev.
ALTER ROLE eventos_app IN DATABASE eventos_dev SET search_path = eventos;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_dev SET search_path = eventos;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_dev SET default_transaction_read_only = on;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_dev SET statement_timeout = '30s';


-- =============================================================================
-- PART 4: verification (read-only). Run in the Query Tool on `eventos_dev`.
-- Expected results are noted above each query. None of these show password values.
-- =============================================================================

-- 4.1 Database: encoding UTF8, owner postgres.
SELECT datname, pg_get_userbyid(datdba) AS owner, pg_encoding_to_char(encoding) AS encoding,
       datcollate, datconnlimit
FROM pg_database WHERE datname = 'eventos_dev';

-- 4.2 Roles: can log in; no elevated attributes (all false); connection limits 20 / 5.
SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication,
       rolbypassrls, rolconnlimit
FROM pg_roles WHERE rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY rolname;

-- 4.3 Passwords set? Expect true for both after the pgAdmin step (shows only true/false).
SELECT rolname, rolpassword IS NOT NULL AS has_password,
       left(rolpassword, 13) = 'SCRAM-SHA-256' AS scram_hashed
FROM pg_authid WHERE rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY rolname;

-- 4.4 Schema `eventos` is owned by eventos_app.
SELECT nspname, pg_get_userbyid(nspowner) AS owner
FROM pg_namespace WHERE nspname IN ('eventos', 'public');

-- 4.5 Privilege matrix. Expected:
--   eventos_app:          db_connect t, db_create_schema f, eventos_usage t, eventos_create t,
--                         public_usage f, public_create f
--   eventos_analytics_ro: db_connect t, db_create_schema f, eventos_usage t, eventos_create f,
--                         public_usage f, public_create f
SELECT r.rolname,
       has_database_privilege(r.rolname, 'eventos_dev', 'CONNECT') AS db_connect,
       has_database_privilege(r.rolname, 'eventos_dev', 'CREATE')  AS db_create_schema,
       has_schema_privilege(r.rolname, 'eventos', 'USAGE')         AS eventos_usage,
       has_schema_privilege(r.rolname, 'eventos', 'CREATE')        AS eventos_create,
       has_schema_privilege(r.rolname, 'public', 'USAGE')          AS public_usage,
       has_schema_privilege(r.rolname, 'public', 'CREATE')         AS public_create
FROM pg_roles r WHERE r.rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY r.rolname;

-- 4.6 PUBLIC has no access to the database or the schemas (expect NO rows).
--     In an ACL, an entry for PUBLIC has an empty grantee, i.e. it starts with "=".
--     A NULL ACL means "built-in defaults", which for a database include PUBLIC CONNECT
--     and TEMP, so NULL is replaced by acldefault() instead of silently matching nothing.
SELECT 'database eventos_dev' AS object,
       COALESCE(datacl, acldefault('d', datdba))::text AS acl
FROM pg_database
  WHERE datname = 'eventos_dev'
    AND COALESCE(datacl, acldefault('d', datdba))::text ~ '(^|[{,])='
UNION ALL
SELECT 'schema ' || nspname,
       COALESCE(nspacl, acldefault('n', nspowner))::text
FROM pg_namespace
  WHERE nspname IN ('eventos', 'public')
    AND COALESCE(nspacl, acldefault('n', nspowner))::text ~ '(^|[{,])=';

-- 4.7 Per-database role settings (search_path; analytics read-only + statement timeout).
SELECT r.rolname, s.setconfig
FROM pg_db_role_setting s
JOIN pg_roles r ON r.oid = s.setrole
JOIN pg_database d ON d.oid = s.setdatabase
WHERE d.datname = 'eventos_dev' ORDER BY r.rolname;

-- 4.8 Password hashing method in use (expect scram-sha-256).
SHOW password_encryption;


-- =============================================================================
-- PART 5: separate TEST database `eventos_test` (for automated integration tests)
-- Same two roles and passwords; same ownership and restrictions as eventos_dev.
-- Integration tests may create and drop tables here freely, so the development data in
-- eventos_dev is never touched. Do NOT add TEST_DATABASE_URL to .env until this has run.
-- =============================================================================

-- 5A. Query Tool on `postgres`. Select and run THIS STATEMENT ALONE.
CREATE DATABASE eventos_test
  WITH OWNER = postgres
       ENCODING = 'UTF8'
       TEMPLATE = template0
       CONNECTION LIMIT = 30;

-- 5B. Open a NEW Query Tool on database `eventos_test`, then run this block.
REVOKE ALL ON DATABASE eventos_test FROM PUBLIC;
GRANT CONNECT ON DATABASE eventos_test TO eventos_app;
GRANT CONNECT ON DATABASE eventos_test TO eventos_analytics_ro;

REVOKE ALL ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA eventos AUTHORIZATION eventos_app;
REVOKE ALL ON SCHEMA eventos FROM PUBLIC;
GRANT USAGE ON SCHEMA eventos TO eventos_analytics_ro;

ALTER ROLE eventos_app IN DATABASE eventos_test SET search_path = eventos;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_test SET search_path = eventos;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_test SET default_transaction_read_only = on;
ALTER ROLE eventos_analytics_ro IN DATABASE eventos_test SET statement_timeout = '30s';

-- 5C. Verification, in the same Query Tool on `eventos_test` (read-only).
-- Expected: database eventos_test / UTF8 / owner postgres; schema eventos owned by
-- eventos_app; the same privilege matrix as 4.5; NO rows from the PUBLIC check;
-- search_path and analytics settings listed for both roles.
SELECT datname, pg_get_userbyid(datdba) AS owner, pg_encoding_to_char(encoding) AS encoding
FROM pg_database WHERE datname = current_database();

SELECT nspname, pg_get_userbyid(nspowner) AS owner
FROM pg_namespace WHERE nspname IN ('eventos', 'public');

SELECT r.rolname,
       has_database_privilege(r.rolname, current_database(), 'CONNECT') AS db_connect,
       has_database_privilege(r.rolname, current_database(), 'CREATE')  AS db_create_schema,
       has_database_privilege(r.rolname, current_database(), 'TEMP')    AS db_temp,
       has_schema_privilege(r.rolname, 'eventos', 'USAGE')              AS eventos_usage,
       has_schema_privilege(r.rolname, 'eventos', 'CREATE')             AS eventos_create,
       has_schema_privilege(r.rolname, 'public', 'CREATE')              AS public_create
FROM pg_roles r WHERE r.rolname IN ('eventos_app', 'eventos_analytics_ro') ORDER BY r.rolname;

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

SELECT r.rolname, s.setconfig
FROM pg_db_role_setting s
JOIN pg_roles r ON r.oid = s.setrole
JOIN pg_database d ON d.oid = s.setdatabase
WHERE d.datname = current_database() ORDER BY r.rolname;


-- =============================================================================
-- UNDO (only if you need to start again). Run as postgres, connected to `postgres`.
-- Each DROP DATABASE must run alone. This DELETES ALL EventOS development data.
-- =============================================================================
-- DROP DATABASE IF EXISTS eventos_test;
-- DROP DATABASE IF EXISTS eventos_dev;
-- (drop both databases before the roles)
-- DROP ROLE IF EXISTS eventos_analytics_ro;
-- DROP ROLE IF EXISTS eventos_app;
