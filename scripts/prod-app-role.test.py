"""Runs scripts/prod-app-role.sql against a throwaway local PostgreSQL cluster.

Run: python3 scripts/prod-app-role.test.py

It needs the PostgreSQL server binaries (initdb, pg_ctl, psql) and skips with a
message otherwise, so a machine without PostgreSQL stays green. It creates its
own cluster in a temporary directory, listening on 127.0.0.1 on a free port,
and deletes it at the end. It never connects to an existing server.
"""

import glob
import os
import shutil
import socket
import subprocess
import tempfile
import unittest

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(SCRIPTS, "prod-app-role.sql")
PROD_SQL = os.path.join(SCRIPTS, "prod-sql.sh")
ADMIN = "cluster_admin"
OLD_APP = "old_app"
APP = "app_runtime"
READONLY = "readonly_checks"
DATABASE = "app"
REFUSAL = "the connected role is not read-only"

FIXTURE = [
    "create table users (id serial primary key, email text, password text, reset_token text)",
    "create table uploads (id serial primary key, owner int references users (id), filename text)",
    "create index uploads_owner_index on uploads (owner)",
    "create sequence free_standing_sequence",
    "create view upload_counts as select owner, count(*) as uploads from uploads group by owner",
    "create type mood as enum ('calm', 'busy')",
    "create domain short_text as text check (length(value) < 50)",
    "create function answer() returns int language sql as 'select 42'",
    f"set role {OLD_APP}; create table knex_migrations (id serial primary key, name text); reset role",
    "insert into users (email, password) values ('someone@example.com', 'hash')",
]


def find_bin_dir():
    candidates = []
    on_path = shutil.which("initdb")
    if on_path:
        candidates.append(os.path.dirname(os.path.realpath(on_path)))
    pg_config = shutil.which("pg_config")
    if pg_config:
        found = subprocess.run([pg_config, "--bindir"], capture_output=True, text=True)
        if found.returncode == 0:
            candidates.append(found.stdout.strip())
    candidates += sorted(glob.glob("/usr/lib/postgresql/*/bin"), reverse=True)
    for candidate in candidates:
        if all(os.path.exists(os.path.join(candidate, name)) for name in ("initdb", "pg_ctl", "psql")):
            return candidate
    return None


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Cluster:
    def __init__(self, bin_dir):
        self.bin_dir = bin_dir
        self.root = tempfile.mkdtemp(prefix="prod-app-role-")
        self.data = os.path.join(self.root, "data")
        self.port = free_port()

    def tool(self, name):
        return os.path.join(self.bin_dir, name)

    def start(self):
        subprocess.run(
            [self.tool("initdb"), "-D", self.data, "-U", ADMIN, "-A", "trust", "-E", "UTF8", "--no-sync"],
            capture_output=True,
            text=True,
            check=True,
        )
        options = f"-p {self.port} -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off"
        subprocess.run(
            [self.tool("pg_ctl"), "-D", self.data, "-l", os.path.join(self.root, "log"), "-o", options, "-w", "start"],
            capture_output=True,
            text=True,
            check=True,
        )

    def stop(self):
        subprocess.run([self.tool("pg_ctl"), "-D", self.data, "-m", "immediate", "-w", "stop"], capture_output=True)
        shutil.rmtree(self.root, ignore_errors=True)

    def psql(self, *args, user=ADMIN, database=DATABASE, stdin=None, cwd=None):
        command = [self.tool("psql"), "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
        command += ["-h", "127.0.0.1", "-p", str(self.port), "-U", user, "-d", database]
        environment = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        return subprocess.run(
            [*command, *args], input=stdin, capture_output=True, text=True, timeout=60, cwd=cwd, env=environment
        )

    def run(self, statement, user=ADMIN, database=DATABASE):
        return self.psql("-c", statement, user=user, database=database)

    def value(self, statement, user=ADMIN, database=DATABASE):
        result = self.run(statement, user=user, database=database)
        if result.returncode != 0:
            raise AssertionError(f"{statement}: {result.stderr}")
        return result.stdout.strip()

    def create_database(self, name):
        for statement in (
            f"create database {name}",
            f"revoke all on database {name} from public",
            f"grant connect on database {name} to public",
        ):
            self.value(statement, database="postgres")
        for statement in FIXTURE:
            self.value(statement, database=name)

    def apply(self, *variables, user=ADMIN, database=DATABASE, script=SCRIPT, cwd=None):
        flags = []
        for variable in variables:
            flags += ["-v", variable]
        return self.psql(*flags, "-f", script, user=user, database=database, cwd=cwd)


def session_preamble():
    return subprocess.run(
        ["bash", "-c", 'eval "$(sed -n "/^session_preamble() {/,/^}/p" "$1")" && session_preamble', "preamble", PROD_SQL],
        capture_output=True,
        text=True,
        check=True,
    ).stdout


OWNERSHIP = """
select c.relname || ':' || r.rolname
from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.oid = c.relowner
where n.nspname = 'public' and c.relkind in ('r', 'v', 'S', 'i')
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
order by 1
"""

SNAPSHOT = """
select (select string_agg(c.relname || '=' || c.relowner::regrole || coalesce(c.relacl::text, ''), ';' order by c.relname)
        from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public')
  || (select string_agg(rolname || rolsuper || rolcanlogin || coalesce(rolconfig::text, ''), ';' order by rolname)
      from pg_roles where rolname not like 'pg\\_%')
  || (select coalesce(string_agg(roleid::regrole || '>' || member::regrole, ';' order by roleid, member), '') from pg_auth_members
      where member::regrole::text not like 'pg\\_%')
  || (select nspacl::text from pg_namespace where nspname = 'public')
  || (select datacl::text from pg_database where datname = current_database())
  || (select string_agg(a.attrelid::regclass || '.' || a.attname || a.attacl::text, ';' order by a.attrelid, a.attnum)
      from pg_attribute a where a.attacl is not null)
"""


class ProdAppRoleTest(unittest.TestCase):
    cluster = None

    @classmethod
    def setUpClass(cls):
        bin_dir = find_bin_dir()
        if bin_dir is None:
            raise unittest.SkipTest("skipping the app role script test: no PostgreSQL server binaries found")
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            raise unittest.SkipTest("skipping the app role script test: initdb does not run as root")
        cls.cluster = Cluster(bin_dir)
        try:
            cls.cluster.start()
        except subprocess.CalledProcessError as error:
            cls.cluster.stop()
            cls.cluster = None
            raise unittest.SkipTest(f"skipping the app role script test: the cluster did not start: {error.stderr}")
        cls.preamble = session_preamble()
        cluster = cls.cluster
        cluster.value(f"create role {OLD_APP} login superuser", database="postgres")
        cluster.create_database(DATABASE)
        cls.has_trgm = cluster.run("create extension pg_trgm with schema public").returncode == 0
        for statement in (
            f"create role {READONLY} login createdb",
            f"grant pg_signal_backend, pg_read_all_data, pg_read_all_stats to {READONLY}",
            f"grant create on schema public to {READONLY}",
            f"grant temporary on database {DATABASE} to {READONLY}",
            f"grant select, insert, update on users to {READONLY}",
            f"grant usage on sequence free_standing_sequence to {READONLY}",
            f"create role {APP} login createrole",
            f"grant pg_signal_backend, pg_execute_server_program to {APP}",
        ):
            cluster.value(statement)
        cls.first_run = cluster.apply(f"app_role={APP}")
        cls.after_first_run = cluster.value(SNAPSHOT)

    @classmethod
    def tearDownClass(cls):
        if cls.cluster is not None:
            cls.cluster.stop()

    def test_the_run_succeeds(self):
        self.assertEqual(self.first_run.returncode, 0, self.first_run.stderr)

    def test_the_app_role_has_no_elevated_attribute_and_no_membership(self):
        attributes = self.cluster.value(
            f"select rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls, rolcanlogin from pg_roles where rolname = '{APP}'"
        )
        memberships = self.cluster.value(f"select count(*) from pg_auth_members where member = '{APP}'::regrole")

        self.assertEqual(attributes, "f|t")
        self.assertEqual(memberships, "0")

    def test_the_app_role_owns_every_relation_that_is_not_part_of_an_extension(self):
        owners = self.cluster.value(OWNERSHIP).splitlines()

        self.assertIn(f"users:{APP}", owners)
        self.assertIn(f"users_id_seq:{APP}", owners)
        self.assertIn(f"uploads_owner_index:{APP}", owners)
        self.assertIn(f"free_standing_sequence:{APP}", owners)
        self.assertIn(f"upload_counts:{APP}", owners)
        self.assertIn(f"knex_migrations:{APP}", owners)
        self.assertEqual([line for line in owners if not line.endswith(f":{APP}")], [])

    def test_the_app_role_owns_the_functions_and_types(self):
        function_owner = self.cluster.value("select proowner::regrole from pg_proc where proname = 'answer'")
        type_owners = self.cluster.value(
            "select string_agg(typowner::regrole::text, ',') from pg_type where typname in ('mood', 'short_text')"
        )

        self.assertEqual(function_owner, APP)
        self.assertEqual(type_owners, f"{APP},{APP}")

    def test_the_schema_the_database_and_the_extension_keep_their_owner(self):
        schema_owner = self.cluster.value("select nspowner::regrole from pg_namespace where nspname = 'public'")
        database_owner = self.cluster.value(f"select datdba::regrole from pg_database where datname = '{DATABASE}'")

        self.assertNotEqual(schema_owner, APP)
        self.assertEqual(database_owner, ADMIN)
        if self.has_trgm:
            extension_function_owner = self.cluster.value(
                "select distinct proowner::regrole from pg_proc where proname = 'similarity'"
            )
            self.assertEqual(extension_function_owner, ADMIN)

    def test_the_app_role_can_run_a_migration_and_ordinary_statements(self):
        statements = (
            "create table public.migrated (id serial primary key, label text)",
            "alter table public.users add column nickname text",
            "create index concurrently users_nickname_index on public.users (nickname)",
            "insert into public.users (email) values ('new@example.com')",
            "update public.uploads set filename = 'x' where id = 0",
            "select pg_advisory_xact_lock(1, 2)",
            "select gen_random_uuid()",
            "alter table public.users drop column nickname",
            "drop table public.migrated",
        )
        for statement in statements:
            result = self.cluster.run(statement, user=APP)
            self.assertEqual(result.returncode, 0, f"{statement}: {result.stderr}")

    def test_the_app_role_cannot_do_what_a_superuser_can(self):
        statements = (
            "copy (select 1) to program 'true'",
            "create extension hstore",
            "create role another_role",
            "alter system set work_mem = '8MB'",
            "select pg_read_file('PG_VERSION')",
            "create schema another_schema",
            "create temporary table scratch (id int)",
        )
        for statement in statements:
            result = self.cluster.run(statement, user=APP)
            self.assertNotEqual(result.returncode, 0, statement)
            self.assertIn("ERROR", result.stderr)

    def test_the_read_only_role_passes_the_prod_sql_role_check(self):
        result = self.cluster.psql(
            "-f", "-", user=READONLY, stdin=self.preamble + "select 'caller sql ran';\n" + "\n;\nROLLBACK;\n"
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("caller sql ran", result.stdout)
        self.assertNotIn(REFUSAL, result.stderr)

    def test_the_read_only_role_loses_what_made_it_too_broad(self):
        attributes = self.cluster.value(f"select rolcreatedb from pg_roles where rolname = '{READONLY}'")
        memberships = self.cluster.value(
            f"select string_agg(roleid::regrole::text, ',' order by 1) from pg_auth_members where member = '{READONLY}'::regrole"
        )

        self.assertEqual(attributes, "f")
        self.assertEqual(memberships, "pg_read_all_stats")
        for statement in (
            "insert into public.users (email) values ('x@example.com')",
            "update public.users set email = 'x@example.com'",
            "select nextval('public.free_standing_sequence')",
            "create table public.made_by_readonly (id int)",
            "create temporary table scratch (id int)",
        ):
            result = self.cluster.run(statement, user=READONLY)
            self.assertNotEqual(result.returncode, 0, statement)
            self.assertIn("permission denied", result.stderr)

    def test_the_read_only_role_reads_tables_but_not_the_hidden_columns(self):
        visible = self.cluster.run("select id, email from public.users", user=READONLY)
        whole_table = self.cluster.run("select count(*) from public.uploads", user=READONLY)
        password = self.cluster.run("select password from public.users", user=READONLY)
        reset_token = self.cluster.run("select reset_token from public.users", user=READONLY)
        star = self.cluster.run("select * from public.users", user=READONLY)

        self.assertEqual(visible.returncode, 0, visible.stderr)
        self.assertEqual(whole_table.returncode, 0, whole_table.stderr)
        for refused in (password, reset_token, star):
            self.assertNotEqual(refused.returncode, 0)
            self.assertIn("permission denied", refused.stderr)

    def test_public_cannot_create_in_the_schema_or_make_temporary_tables(self):
        acl = self.cluster.value(
            f"select has_schema_privilege('public', 'public', 'CREATE') or has_database_privilege('public', '{DATABASE}', 'TEMPORARY')"
        )

        self.assertEqual(acl, "f")

    def test_a_second_run_changes_nothing(self):
        second = self.cluster.apply(f"app_role={APP}")

        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.cluster.value(SNAPSHOT), self.after_first_run)

    def test_the_old_superuser_role_is_untouched(self):
        attributes = self.cluster.value(f"select rolsuper, rolcanlogin from pg_roles where rolname = '{OLD_APP}'")
        still_works = self.cluster.run("select count(*) from public.users", user=OLD_APP)

        self.assertEqual(attributes, "t|t")
        self.assertEqual(still_works.returncode, 0, still_works.stderr)

    def assert_refused_on_a_fresh_database(self, name, reason, *variables, user=ADMIN):
        self.cluster.create_database(name)
        before = self.cluster.value(SNAPSHOT, database=name)

        result = self.cluster.apply(*variables, user=user, database=name)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)
        self.assertEqual(self.cluster.value(SNAPSHOT, database=name), before)

    def test_refuses_without_a_role_name(self):
        self.assert_refused_on_a_fresh_database("no_name", "pass the new role name")

    def test_refuses_an_existing_superuser_as_the_app_role(self):
        self.assert_refused_on_a_fresh_database("superuser_name", "exists and is a superuser", f"app_role={OLD_APP}")

    def test_refuses_the_session_role_as_the_app_role(self):
        self.assert_refused_on_a_fresh_database("session_name", "cannot be the session role", f"app_role={ADMIN}")

    def test_refuses_the_read_only_role_as_the_app_role(self):
        self.assert_refused_on_a_fresh_database("readonly_name", "cannot be the session role", f"app_role={READONLY}")

    def test_refuses_a_role_name_that_is_not_a_plain_identifier(self):
        self.assert_refused_on_a_fresh_database("odd_name", "plain lowercase role name", 'app_role=App"Role')

    def test_refuses_a_session_that_is_not_a_superuser(self):
        self.assert_refused_on_a_fresh_database("not_superuser", "run this as a superuser", "app_role=someone_new", user=APP)

    def test_a_dry_run_changes_nothing(self):
        self.cluster.create_database("dry_run")
        before = self.cluster.value(SNAPSHOT, database="dry_run")

        result = self.cluster.apply("app_role=dry_run_role", "dry_run=1", database="dry_run")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dry run", result.stdout)
        self.assertEqual(self.cluster.value(SNAPSHOT, database="dry_run"), before)

    def test_runs_from_another_directory(self):
        self.cluster.create_database("other_directory")

        result = self.cluster.apply("app_role=other_directory_role", database="other_directory", cwd=tempfile.gettempdir())

        self.assertEqual(result.returncode, 0, result.stderr)

    def test_a_lock_held_by_another_session_fails_the_run_and_changes_nothing(self):
        self.cluster.create_database("locked")
        before = self.cluster.value(SNAPSHOT, database="locked")
        holder = subprocess.Popen(
            [self.cluster.tool("psql"), "-X", "-q", "-h", "127.0.0.1", "-p", str(self.cluster.port), "-U", ADMIN, "-d", "locked",
             "-c", "begin; lock table public.users in access share mode; select pg_sleep(12)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            for _ in range(50):
                if self.cluster.value("select count(*) from pg_locks where relation = 'public.users'::regclass", database="locked") != "0":
                    break
            result = self.cluster.apply("app_role=locked_role", database="locked")
        finally:
            holder.kill()
            holder.wait()

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("lock timeout", result.stderr)
        self.assertEqual(self.cluster.value(SNAPSHOT, database="locked"), before)


if __name__ == "__main__":
    unittest.main()
