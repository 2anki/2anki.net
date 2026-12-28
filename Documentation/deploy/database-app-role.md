# Moving the app off a superuser database role

The app should connect to PostgreSQL as a role that owns its tables and can do
nothing else: no superuser, no role memberships. `scripts/prod-app-role.sql`
sets that role up. This page is the order to run things in, how to check each
step, and how to go back.

Nothing here runs on its own. An admin runs each step by hand on the box.

## What the app needs from its role

The app needs no superuser right. It needs exactly this:

| Need | Why | Where |
| --- | --- | --- |
| Ownership of the tables in schema `public` | Migrations alter and drop tables and build indexes, `CREATE INDEX CONCURRENTLY` included | `migrations/`, run at boot by `setupDatabase` in `src/data_layer/index.ts` |
| `CREATE` on schema `public` | Migrations create tables, among them `knex_migrations` and its lock table | same |
| `CONNECT` on the database | Every connection | `src/data_layer/index.ts` |

Everything else the code calls is open to any role: `gen_random_uuid()` is
built in, the advisory locks (`pg_advisory_xact_lock`) take no privilege, and
`lock_timeout` and `statement_timeout` are ordinary settings. No migration
creates an extension, and nothing calls `COPY ... PROGRAM`,
`pg_terminate_backend` or a server file function. The nightly backup
(`scripts/backup-postgres.sh`, [database-backup.md](database-backup.md)) reads
`DATABASE_URL` too; `pg_dump` works as the owner of the tables.

One thing changes for later work: a migration that needs `CREATE EXTENSION`
will fail at boot as this role. An admin creates the extension first, and the
migration then uses it.

## What the script does

Read the header of `scripts/prod-app-role.sql` for the full list. In short, in
one transaction: it creates the new role, gives it `CONNECT`, and `USAGE` and
`CREATE` on schema `public`, makes it the owner of everything in `public` that
is not part of an extension, brings the read-only role `readonly_checks` back
to `SELECT` only with the secret columns hidden (creating it if it is missing),
and checks the result. It fails and undoes everything if a check does not hold.

It does not touch the role the app uses today. That role keeps working after
the ownership change because it is a superuser, which is what makes the
rollback one line.

It sets no password.

## Before you start

- Pick a quiet hour. Each ownership change takes an exclusive lock on its table
  and keeps it until the script ends. Behind a long-running query the lock has
  to wait, and requests on the tables already changed wait with it, so the
  script gives up after 5 seconds on one table, changes nothing, and can be run
  again.
- Do not start during a deploy, and do not merge to `main` until the last step
  is done: a migration that runs as the old role in between creates tables the
  new role does not own. If that happens, run the script again; it picks them
  up.
- Stay away from 02:30 UTC, when the nightly backup runs, and check that none is
  running (`pgrep -f backup-postgres`).
- Take a fresh backup: `systemctl start 2anki-backup.service` on the backup
  machine ([database-backup.md](database-backup.md)). The script changes owners
  and grants only, never rows, but take the backup anyway.
- A role that is not a superuser cannot use the connections PostgreSQL reserves
  for superusers. Compare `show max_connections` and
  `show superuser_reserved_connections` with the pool sizes
  (`src/data_layer/index.ts`, and the conversion children in
  `src/lib/conversionProcessPool.ts`) for two colors running at once.

## Steps

Run these on the box. `<database>` is the app's database and `<new role>` is
the name you choose for the new role, for example `app_runtime`. The commands
use `sudo -u postgres psql` for the superuser session; use whatever superuser
sign-in the box has. If `postgres` cannot read the checkout (`Permission
denied`), copy `scripts/prod-app-role.sql` and `scripts/prod-readonly-grants.sql`
into one directory it can read and run them from there.

1. **Rehearse.** A dry run does everything and rolls it back:

   ```bash
   cd ~/src/github.com/2anki/2anki.net
   sudo -u postgres psql -X -v ON_ERROR_STOP=1 -v app_role=<new role> -v dry_run=1 \
     -d <database> -f scripts/prod-app-role.sql
   ```

   It must end with `dry run: rolled back, nothing changed` and show the new
   role owning every table, `superuser` false and `memberships` 0.

2. **Run it.** The same command without `-v dry_run=1`. The last line starts with
   `done.`.
   The app keeps running as the old role throughout.

3. **Set the password.** `\password` prompts for it and sends only the hash, so
   it is in no file and no shell history:

   ```bash
   sudo -u postgres psql -X -d <database> -c '\password <new role>'
   ```

   Do the same for `readonly_checks` only if this run created it.

4. **Check the role** (queries under [Verification](#verification)), and check
   that it can sign in the way the app will. Use the host, port and database
   from the `DATABASE_URL` line of the app's `.env`, and type the password when
   `psql` asks for it, never on the command line:

   ```bash
   psql -X -W -h <host> -p <port> -U <new role> -d <database> -c 'select current_user, count(*) from knex_migrations'
   ```

   If this is refused, `pg_hba.conf` does not allow the new role yet. Fix that
   before going on; the app is still on the old role and nothing is broken.

5. **Switch the app.** In an editor, change the user and password in the
   `DATABASE_URL` line of the app's `.env`. A password with characters such as
   `/`, `@` or `%` has to be percent-encoded there. Keep the old line for the
   rollback in a password manager, or in a file only you can read (mode 600)
   that you delete when the old role is closed: it holds a superuser's password.
   Start the other color with the build that is already on disk:

   ```bash
   cd ~/src/github.com/2anki/2anki.net
   export GIT_SHA=$(git rev-parse HEAD)
   scripts/deploy-blue-green.sh
   ```

   The new color boots with the new role, runs `migrate.latest` as it, and has
   to pass the health check and the smoke check, which runs a real conversion,
   before Apache routes to it. If it fails, the old color never stopped serving
   ([blue-green.md](blue-green.md)).

6. **Verify** with the queries below, then run `/deploy-status`. Start the backup
   once more on the backup machine, to prove the dump works as the new role.

7. **Leave `READONLY_DATABASE_URL` alone.** `scripts/prod-sql.sh` refuses to run
   when it names the same user as `DATABASE_URL`, so the two stay different.

After a week without a rollback, close the old door: `ALTER ROLE <old role>
NOLOGIN;`. First make sure you can sign in as another superuser (`sudo -u
postgres psql`), or nobody can undo it. It is undone with `LOGIN`. Dropping the
old role or its superuser attribute is a later, separate decision.

## Verification

The app role is not a superuser and holds nothing extra. Every boolean must be
`f` and `memberships` must be 0:

```sql
select r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls,
  (select count(*) from pg_auth_members m where m.member = r.oid) as memberships
from pg_roles r where r.rolname = '<new role>';
```

Everything in `public` outside the extensions belongs to it. This must return
no rows:

```sql
select c.relname, c.relkind, c.relowner::regrole
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relowner <> '<new role>'::regrole
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass
    and d.objid = c.oid and d.deptype = 'e');
```

The running app is on the new role. After step 5 every `client backend` row for
the app must show the new role and `f`:

```sql
select a.usename, r.rolsuper, count(*)
from pg_stat_activity a join pg_roles r on r.oid = a.usesysid
where a.datname = current_database() and a.backend_type = 'client backend'
group by 1, 2;
```

A migration works. Booting is the proof: `setupDatabase` runs `migrate.latest`
and exits the process on any error, so a color that reports its sha on
`/api/version` has taken the migration lock and read `knex_migrations` as the
new role. To prove a schema change without waiting for the next real
migration, run this as the new role; it leaves nothing behind:

```sql
begin;
set local lock_timeout = '2s';
create table public.app_role_check (id serial primary key);
alter table public.users add column app_role_check int;
rollback;
```

A normal request works. The smoke check in step 5 already uploaded a file and
got a deck back. From your own machine, sign in on the site, convert a small
file, and read the window since the switch with `scripts/prod-errors.sh`: no
`permission denied` and no `must be owner` lines.

The read-only role still passes its own check. `scripts/prod-sql.sh` runs that
check on every call, so one read from your own machine proves it:

```bash
echo 'select count(*) from knex_migrations;' > /tmp/role-check.sql
scripts/prod-sql.sh /tmp/role-check.sql
```

## Rollback

The old role was never changed, so going back is the old line:

1. Put the old `DATABASE_URL` line back in the app's `.env`.
2. Restart onto it: `export GIT_SHA=$(git rev-parse HEAD)` and
   `scripts/deploy-blue-green.sh`, as in step 5.

The ownership change stays. It does not need undoing: the old role is a
superuser and works with tables it does not own. The new role can stay too,
unused, until the next attempt.

## Afterwards

- A table added by a later migration belongs to the app role from the start.
  The migration that creates it runs `scripts/prod-readonly-grants.sql` as the
  app role, which owns every table, so the read-only role can read it with the
  secret columns hidden ("Read-only database role" in
  `.claude/docs/prod-ops.md`). A migration that runs as a role owning only some
  tables fails on the first one it does not own, so keep ownership whole.
- Run `scripts/prod-app-role.sql` again at any time to check the state. A run
  that changes nothing prints the same two rows.

## Tests

`python3 scripts/prod-app-role.test.py` starts a throwaway PostgreSQL cluster
in a temporary directory, runs the script, and checks the roles, the
ownership, the refusals, the dry run and the lock timeout. It skips when the
PostgreSQL server binaries are not installed.
