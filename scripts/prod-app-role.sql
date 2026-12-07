-- Moves the application off a superuser database role. An admin runs it once,
-- as a superuser, connected to the application's database:
--
--   psql -X -v ON_ERROR_STOP=1 -v app_role=<new role name> -d <database> -f scripts/prod-app-role.sql
--
-- Add -v dry_run=1 to run everything and roll it back. A dry run still takes
-- the same short table locks. Run it from the scripts directory or by path:
-- it includes prod-readonly-grants.sql, which sits next to it.
--
-- The runbook, with the order of steps, the verification queries and the
-- rollback, is Documentation/deploy/database-app-role.md.
--
-- What it does, in one transaction:
--   1. Creates the role named by app_role (or corrects it if it exists) as
--      LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION,
--      NOBYPASSRLS, and removes every role membership it holds.
--   2. Grants it CONNECT on this database and USAGE and CREATE on schema
--      public. The app runs its migrations at boot, so it creates, alters and
--      drops tables; that takes CREATE on the schema and ownership of the
--      tables, and nothing else.
--   3. Makes it the owner of every table, view, materialized view, foreign
--      table, free-standing sequence, function and type in schema public that
--      does not belong to an extension. Indexes and the sequences behind
--      serial columns follow their table. The schema, the database and the
--      extensions keep their owner.
--   4. Creates the read-only role readonly_checks if it is missing, strips
--      every attribute, membership (the three statistics-reading roles
--      excepted), write privilege and CREATE or TEMPORARY right from it,
--      revokes CREATE on schema public and TEMPORARY on the database from
--      PUBLIC, and then re-applies the column-aware SELECT grants from
--      prod-readonly-grants.sql.
--   5. Checks the result and fails, undoing everything, if anything is left
--      over.
--
-- It sets no password and holds no secret. A role it creates cannot sign in
-- with a password until the operator sets one with psql's \password command,
-- which prompts for it and sends only the hash.
--
-- It refuses to run unless the session is a superuser, and refuses an app_role
-- that names the session's own role, readonly_checks, a pg_ role, or an
-- existing superuser: the role the app uses today stays untouched, so the
-- rollback is the old connection string.
--
-- Idempotent: a second run changes nothing. Each ownership change takes a
-- brief exclusive lock on its table; lock_timeout makes the run fail cleanly,
-- changing nothing, rather than queue behind a long query. Re-run it then.
-- Tests: python3 scripts/prod-app-role.test.py (a throwaway local cluster).
\set ON_ERROR_STOP on
\if :{?app_role}
\else
\set app_role ''
\endif

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog;
SELECT pg_catalog.set_config('prod_app_role.name', :'app_role', true) AS app_role;

DO $app_role$
DECLARE
  app_role text := pg_catalog.current_setting('prod_app_role.name');
  app_role_oid oid;
  item record;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = session_user) THEN
    RAISE EXCEPTION 'refused: run this as a superuser';
  END IF;
  IF app_role = '' THEN
    RAISE EXCEPTION 'refused: pass the new role name with -v app_role=<name>';
  END IF;
  IF app_role !~ '^[a-z_][a-z0-9_]{0,62}$' THEN
    RAISE EXCEPTION 'refused: app_role must be a plain lowercase role name';
  END IF;
  IF app_role IN (session_user, current_user, 'readonly_checks', 'public') OR pg_catalog.left(app_role, 3) = 'pg_' THEN
    RAISE EXCEPTION 'refused: app_role cannot be the session role, readonly_checks or a pg_ role';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = app_role AND rolsuper) THEN
    RAISE EXCEPTION 'refused: role % exists and is a superuser. Pick a new role name; the role the app uses today stays as it is, so the old connection string remains the rollback', app_role;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = app_role) THEN
    EXECUTE pg_catalog.format('CREATE ROLE %I', app_role);
  END IF;
  EXECUTE pg_catalog.format(
    'ALTER ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    app_role
  );
  SELECT oid INTO app_role_oid FROM pg_catalog.pg_roles WHERE rolname = app_role;

  FOR item IN
    SELECT g.rolname
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
    WHERE m.member = app_role_oid
  LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM %I', item.rolname, app_role);
  END LOOP;

  EXECUTE pg_catalog.format('GRANT CONNECT ON DATABASE %I TO %I', pg_catalog.current_database(), app_role);
  EXECUTE pg_catalog.format('GRANT USAGE, CREATE ON SCHEMA public TO %I', app_role);

  FOR item IN
    SELECT c.relname,
      CASE c.relkind
        WHEN 'v' THEN 'VIEW'
        WHEN 'm' THEN 'MATERIALIZED VIEW'
        WHEN 'S' THEN 'SEQUENCE'
        WHEN 'f' THEN 'FOREIGN TABLE'
        ELSE 'TABLE'
      END AS kind
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND c.relowner <> app_role_oid
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e'
      )
      AND NOT (
        c.relkind = 'S' AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid
            AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype IN ('a', 'i')
        )
      )
    ORDER BY c.relkind = 'S', c.relname
  LOOP
    EXECUTE pg_catalog.format('ALTER %s public.%I OWNER TO %I', item.kind, item.relname, app_role);
  END LOOP;

  FOR item IN
    SELECT p.oid::pg_catalog.regprocedure::text AS signature
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proowner <> app_role_oid
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE pg_catalog.format('ALTER ROUTINE %s OWNER TO %I', item.signature, app_role);
  END LOOP;

  FOR item IN
    SELECT t.typname
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
    WHERE n.nspname = 'public'
      AND t.typowner <> app_role_oid
      AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.objid = t.oid AND d.deptype = 'e'
      )
  LOOP
    EXECUTE pg_catalog.format('ALTER TYPE public.%I OWNER TO %I', item.typname, app_role);
  END LOOP;

  FOR item IN
    SELECT n.nspname
    FROM pg_catalog.pg_namespace n
    WHERE pg_catalog.left(n.nspname, 3) <> 'pg_' AND n.nspname NOT IN ('information_schema', 'public')
  LOOP
    RAISE NOTICE 'schema % is not handled by this script: only schema public is', item.nspname;
  END LOOP;
END
$app_role$;

DO $readonly_role$
DECLARE
  readonly_role constant text := 'readonly_checks';
  kept_memberships constant text[] := ARRAY['pg_read_all_settings', 'pg_read_all_stats', 'pg_stat_scan_tables'];
  readonly_oid oid;
  settings text[];
  item record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = readonly_role) THEN
    EXECUTE pg_catalog.format('CREATE ROLE %I LOGIN', readonly_role);
  END IF;
  EXECUTE pg_catalog.format(
    'ALTER ROLE %I NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    readonly_role
  );
  SELECT oid, rolconfig INTO readonly_oid, settings FROM pg_catalog.pg_roles WHERE rolname = readonly_role;

  FOR item IN
    SELECT g.rolname
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
    WHERE m.member = readonly_oid AND NOT (g.rolname = ANY (kept_memberships))
  LOOP
    EXECUTE pg_catalog.format('REVOKE %I FROM %I', item.rolname, readonly_role);
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(settings) AS s(entry) WHERE s.entry LIKE 'statement_timeout=%') THEN
    EXECUTE pg_catalog.format('ALTER ROLE %I SET statement_timeout = %L', readonly_role, '120s');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(settings) AS s(entry) WHERE s.entry LIKE 'temp_file_limit=%') THEN
    EXECUTE pg_catalog.format('ALTER ROLE %I SET temp_file_limit = %L', readonly_role, '1GB');
  END IF;

  EXECUTE 'REVOKE CREATE ON SCHEMA public FROM PUBLIC';
  EXECUTE pg_catalog.format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', pg_catalog.current_database());
  EXECUTE pg_catalog.format('REVOKE ALL ON DATABASE %I FROM %I', pg_catalog.current_database(), readonly_role);
  EXECUTE pg_catalog.format('GRANT CONNECT ON DATABASE %I TO %I', pg_catalog.current_database(), readonly_role);
  EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA public FROM %I', readonly_role);
  EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA public TO %I', readonly_role);
  EXECUTE pg_catalog.format(
    'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM %I',
    readonly_role
  );
  EXECUTE pg_catalog.format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', readonly_role);
END
$readonly_role$;

\ir prod-readonly-grants.sql

DO $verify$
DECLARE
  app_role text := pg_catalog.current_setting('prod_app_role.name');
  app_role_oid oid;
  readonly_oid oid;
  leftover text;
BEGIN
  SELECT oid INTO app_role_oid FROM pg_catalog.pg_roles WHERE rolname = app_role;
  SELECT oid INTO readonly_oid FROM pg_catalog.pg_roles WHERE rolname = 'readonly_checks';

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE oid IN (app_role_oid, readonly_oid)
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'check failed: a role still has an elevated attribute';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = app_role_oid) THEN
    RAISE EXCEPTION 'check failed: role % is still a member of another role', app_role;
  END IF;

  SELECT pg_catalog.string_agg(c.relname, ', ') INTO leftover
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'i', 'I')
    AND c.relowner <> app_role_oid
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e'
    );
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'check failed: not owned by %: %', app_role, leftover;
  END IF;

  SELECT pg_catalog.string_agg(pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid), ', ') INTO leftover
  FROM pg_catalog.pg_shdepend d
  WHERE d.deptype = 'o' AND d.refobjid = readonly_oid
    AND d.dbid IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()));
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'check failed: readonly_checks owns %. Give those to another role, then run this again', leftover;
  END IF;

  SELECT pg_catalog.string_agg(c.relname, ', ') INTO leftover
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    AND CASE
      WHEN c.relkind = 'S' THEN pg_catalog.has_sequence_privilege(readonly_oid, c.oid, 'USAGE, UPDATE')
      ELSE pg_catalog.has_table_privilege(readonly_oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        OR pg_catalog.has_any_column_privilege(readonly_oid, c.oid, 'INSERT, UPDATE, REFERENCES')
    END;
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'check failed: readonly_checks can still write %. Another role granted that; revoke it as that role, then run this again', leftover;
  END IF;
  IF pg_catalog.has_schema_privilege(readonly_oid, 'public', 'CREATE')
    OR pg_catalog.has_database_privilege(readonly_oid, pg_catalog.current_database(), 'CREATE, TEMPORARY') THEN
    RAISE EXCEPTION 'check failed: readonly_checks can still create objects in this database';
  END IF;
END
$verify$;

SELECT r.rolname AS role, r.rolsuper AS superuser, r.rolcanlogin AS can_login,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid) AS memberships,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relowner = r.oid) AS tables_owned
FROM pg_catalog.pg_roles r
WHERE r.rolname IN (pg_catalog.current_setting('prod_app_role.name'), 'readonly_checks')
ORDER BY r.rolname;

\if :{?dry_run}
ROLLBACK;
\echo 'dry run: rolled back, nothing changed'
\else
COMMIT;
\echo 'done. Set a password for a role this created with \\password <role>, then follow Documentation/deploy/database-app-role.md'
\endif
