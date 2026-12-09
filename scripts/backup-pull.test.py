#!/usr/bin/env python3
"""Tests for scripts/backup-pull.sh and backup-postgres.sh together.

ssh is a stub that runs the production script the way the forced command does,
so both ends of the transfer are the real scripts. The database, encryption and
mail tools are stubbed.
"""
import hashlib
import os
import pathlib
import stat
import subprocess
import tempfile
import time
import unittest

HERE = pathlib.Path(__file__).parent
PULL = HERE / 'backup-pull.sh'
SERVER = HERE / 'backup-postgres.sh'
DB_PASSWORD = 's3cret-db-password'
CIPHERTEXT = b'cipher\x00text\nwith bytes \xff\xfe\n\n'


class BackupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.calls = self.root / 'calls.log'
        self.mail = self.root / 'mail.log'
        self.pg_env = self.root / 'pg.env'
        self.work = self.root / 'work'
        self.state = self.root / 'state'
        self.store = self.root / 'dumps'
        self.key = self.root / 'public.asc'
        self.key.write_text('public key')
        self.cipher = self.root / 'cipher.bin'
        self.cipher.write_bytes(CIPHERTEXT)
        self.env_file = self.root / '.env'
        self.env_file.write_text(
            f'DATABASE_URL="postgres://u:{DB_PASSWORD}@localhost:5432/2anki"\n'
            'BACKUP_ALERT_EMAIL=ops@example.test\n'
        )
        self.stub('pg_dump', f'echo "$PGUSER|$PGPASSWORD|$PGHOST|$PGPORT|$PGDATABASE" > {self.pg_env}; for a in "$@"; do case "$a" in --file=*) echo plain-rows > "${{a#--file=}}";; esac; done')
        self.stub('pg_restore', 'echo "1; 0 0 TABLE DATA public users owner"')
        self.stub('gpg', f'while [ $# -gt 0 ]; do if [ "$1" = --output ]; then o="$2"; fi; shift; done; cat {self.cipher} > "$o"')
        self.stub('sendmail', f'cat >> {self.mail}')
        self.stub('flock', 'if [ -n "${FAKE_LOCKED:-}" ]; then while [ $# -gt 0 ]; do case "$1" in -E|--conflict-exit-code) exit "$2";; esac; shift; done; exit 1; fi')
        self.stub('sync', ':')
        self.stub('date', 'case "$*" in *%s*) exec /bin/date -u +%s;; *%a*) echo "${FAKE_WEEKDAY:-Mon}";; *%Y-%m*) echo "${FAKE_MONTH:-2026-12}";; esac')
        self.stub('ssh', f'for last in "$@"; do :; done; SSH_ORIGINAL_COMMAND="$last" bash {SERVER} ssh')

    def tearDown(self):
        self.tmp.cleanup()

    def stub(self, name, body):
        path = self.bin / name
        path.write_text(f'#!/bin/bash\necho "{name} $*" >> {self.calls}\n{body}\n')
        path.chmod(path.stat().st_mode | stat.S_IEXEC)

    def run_script(self, script, *args, **extra):
        env = {
            'PATH': f'{self.bin}:/usr/bin:/bin:/sbin',
            'HOME': str(self.root),
            'BACKUP_ENV_FILE': str(self.env_file),
            'BACKUP_PUBLIC_KEY': str(self.key),
            'BACKUP_WORK_ROOT': str(self.work),
            'BACKUP_STATE_DIR': str(self.state),
            'BACKUP_REMOTE': 'backup@example.test',
            'BACKUP_STORE': str(self.store),
            **extra,
        }
        return subprocess.run(['bash', str(script), *args], env=env, capture_output=True, timeout=60)

    def leave_a_killed_run(self):
        leftover = self.work / 'run.killed'
        leftover.mkdir(parents=True)
        (leftover / 'dump').write_text('plain rows')
        return leftover

    def pull(self, **extra):
        return self.run_script(PULL, **extra)

    def server(self, request, **extra):
        return self.run_script(SERVER, 'ssh', SSH_ORIGINAL_COMMAND=request, **extra)

    def stored(self):
        return sorted(p.name for p in self.store.glob('*.gpg'))

    def calls_text(self):
        return self.calls.read_text() if self.calls.exists() else ''

    def confirmed(self):
        return (self.state / 'last-stored').exists()

    def assert_alerted(self, stage):
        mail = self.mail.read_text()
        self.assertIn('To: ops@example.test', mail)
        self.assertIn(stage, mail)
        self.assertNotIn(DB_PASSWORD, mail)

    def assert_nothing_stored(self, result):
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.stored(), [])
        self.assertFalse(self.confirmed())
        self.assertFalse((self.store / '.incoming').exists())


class FetchTest(BackupTest):
    def test_stores_the_encrypted_dump_byte_for_byte_and_confirms_it(self):
        result = self.pull()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.store / 'daily-Mon.dump.gpg').read_bytes(), CIPHERTEXT)
        self.assertTrue(self.confirmed())
        self.assertFalse(self.mail.exists())

    def test_leaves_no_working_files_on_either_side(self):
        self.pull()
        self.assertEqual(list(self.work.glob('run.*')), [])
        self.assertFalse((self.store / '.incoming').exists())
        self.assertFalse((self.store / '.header').exists())

    def test_the_first_dump_of_a_month_outlives_its_weekday(self):
        self.pull()
        self.cipher.write_bytes(b'a week later')
        self.pull()
        self.assertEqual((self.store / 'daily-Mon.dump.gpg').read_bytes(), b'a week later')
        self.assertEqual((self.store / 'monthly-2026-12.dump.gpg').read_bytes(), CIPHERTEXT)

    def test_keeps_only_the_three_newest_months_across_a_new_year(self):
        self.store.mkdir()
        for month in ('2026-09', '2026-10', '2026-11', '2026-12'):
            (self.store / f'monthly-{month}.dump.gpg').write_text('old')
        (self.store / 'monthly-notes.dump.gpg').write_text('not a month')
        self.pull(FAKE_MONTH='2027-01')
        self.assertEqual(self.stored(), [
            'daily-Mon.dump.gpg',
            'monthly-2026-11.dump.gpg',
            'monthly-2026-12.dump.gpg',
            'monthly-2027-01.dump.gpg',
            'monthly-notes.dump.gpg',
        ])

    def test_a_dump_cut_short_replaces_nothing(self):
        self.pull()
        self.stub('ssh', f'for last in "$@"; do :; done; SSH_ORIGINAL_COMMAND="$last" bash {SERVER} ssh | head -c 80')
        (self.state / 'last-stored').unlink()
        result = self.pull()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.store / 'daily-Mon.dump.gpg').read_bytes(), CIPHERTEXT)
        self.assertFalse(self.confirmed())

    def test_a_damaged_dump_is_not_stored(self):
        self.stub('ssh', f'printf "%s %s\\n" {"0" * 64} 4; printf abcd')
        self.assert_nothing_stored(self.pull())

    def test_an_answer_without_a_checksum_is_not_stored(self):
        self.stub('ssh', 'echo hello; echo world')
        self.assert_nothing_stored(self.pull())

    def test_stores_nothing_when_production_fails(self):
        self.stub('pg_dump', 'exit 3')
        self.assert_nothing_stored(self.pull())
        self.assert_alerted('dumping the database')

    def test_removes_no_old_month_when_the_fetch_fails(self):
        self.store.mkdir()
        (self.store / 'monthly-2020-01.dump.gpg').write_text('old')
        self.stub('pg_dump', 'exit 3')
        self.pull()
        self.assertEqual(self.stored(), ['monthly-2020-01.dump.gpg'])

    def fake_stream(self, declared_size, body_command):
        self.stub('ssh', f'for last in "$@"; do :; done; if [ "$last" != send ]; then SSH_ORIGINAL_COMMAND="$last" exec bash {SERVER} ssh; fi; printf "%s %s\\n" {"a" * 64} {declared_size}; {body_command}')

    def assert_refused_as_too_large(self, result):
        self.assert_nothing_stored(result)
        self.assertIn(b'BACKUP_MAX_BYTES', result.stderr)
        self.assert_alerted('larger than the limit')
        written = sum(p.stat().st_size for p in self.store.rglob('*') if p.is_file())
        self.assertLessEqual(written, 1024)

    def test_stops_a_stream_longer_than_its_header_at_the_limit(self):
        self.fake_stream(10, 'head -c 4096 /dev/zero')
        self.assert_refused_as_too_large(self.pull(BACKUP_MAX_BYTES='1024'))

    def test_refuses_a_dump_declared_larger_than_the_limit_without_reading_it(self):
        self.fake_stream(4096, 'printf abcdefghij')
        self.assert_refused_as_too_large(self.pull(BACKUP_MAX_BYTES='1024'))

    def test_refuses_a_real_dump_one_byte_over_the_limit(self):
        self.assert_refused_as_too_large(self.pull(BACKUP_MAX_BYTES=str(len(CIPHERTEXT) - 1)))

    def test_stores_a_dump_exactly_at_the_limit(self):
        result = self.pull(BACKUP_MAX_BYTES=str(len(CIPHERTEXT)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.store / 'daily-Mon.dump.gpg').read_bytes(), CIPHERTEXT)

    def test_refuses_to_run_with_a_limit_that_is_not_a_number(self):
        result = self.pull(BACKUP_MAX_BYTES='10G')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'BACKUP_MAX_BYTES', result.stderr)
        self.assertNotIn('ssh', self.calls_text())

    def test_checks_the_host_key_and_never_asks(self):
        self.pull()
        call = next(l for l in self.calls_text().splitlines() if l.startswith('ssh '))
        self.assertIn('StrictHostKeyChecking=yes', call)
        self.assertIn('BatchMode=yes', call)


class ServerTest(BackupTest):
    def test_answers_with_the_checksum_and_size_first(self):
        header, body = self.server('send').stdout.split(b'\n', 1)
        expected = f'{hashlib.sha256(CIPHERTEXT).hexdigest()} {len(CIPHERTEXT)}'
        self.assertEqual(header.decode(), expected)
        self.assertEqual(body, CIPHERTEXT)

    def test_refuses_every_other_command_without_touching_the_database(self):
        for request in ('', 'bash', 'send; id', 'send\nid', 'check', 'confirm', 'confirm ../../x', f'confirm {"a" * 64} x', '$(id)', 'too-large x', 'too-large\nid'):
            with self.subTest(request=request):
                result = self.server(request)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, b'')
        self.assertNotIn('pg_dump', self.calls_text())
        self.assertFalse(self.mail.exists())

    def test_refuses_to_confirm_a_dump_it_did_not_send(self):
        self.server('send')
        self.assertNotEqual(self.server(f'confirm {"a" * 64}').returncode, 0)
        self.assertFalse(self.confirmed())

    def test_keeps_the_password_out_of_process_arguments(self):
        self.server('send')
        self.assertNotIn(DB_PASSWORD, self.calls_text())
        self.assertEqual(self.pg_env.read_text().strip(), f'u|{DB_PASSWORD}|localhost|5432|2anki')

    def test_decodes_a_password_with_escaped_characters(self):
        self.env_file.write_text(self.env_file.read_text().replace(DB_PASSWORD, 'p%40ss'))
        self.server('send')
        self.assertIn('|p@ss|', self.pg_env.read_text())

    def test_a_long_listing_after_the_users_table_does_not_fail_the_backup(self):
        self.stub('pg_restore', 'echo "1; 0 0 TABLE DATA public users owner"; seq 1 200000')
        self.assertEqual(self.server('send').returncode, 0)
        self.assertFalse(self.mail.exists())

    def test_sends_nothing_and_alerts_when_a_step_fails(self):
        for tool, body, stage in (
            ('pg_dump', 'exit 3', 'dumping the database'),
            ('pg_restore', 'echo nothing useful', 'checking the dump can be read'),
            ('gpg', 'exit 2', 'encrypting the dump'),
        ):
            with self.subTest(tool=tool):
                before = (self.bin / tool).read_text()
                self.stub(tool, body)
                result = self.server('send')
                (self.bin / tool).write_text(before)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')
                self.assert_alerted(stage)
                self.assertEqual(list(self.work.glob('run.*')), [])

    def test_a_second_run_at_the_same_time_leaves_the_first_alone(self):
        running = self.work / 'run.first'
        running.mkdir(parents=True)
        self.assertNotEqual(self.server('send', FAKE_LOCKED='1').returncode, 0)
        self.assertTrue(running.exists())
        self.assertNotIn('pg_dump', self.calls_text())
        self.assert_alerted('Another backup is already running')

    def assert_failure_named(self, result, words, stage):
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        self.assert_alerted(stage)
        mail = self.mail.read_text()
        self.assertIn(words, mail)
        self.assertNotIn('already running', mail)

    @unittest.skipIf(os.geteuid() == 0, 'root is not stopped by file permissions')
    def test_names_a_permission_error_instead_of_a_running_backup(self):
        self.work.mkdir()
        self.work.chmod(0o500)
        try:
            result = self.server('send')
        finally:
            self.work.chmod(0o700)
        self.assert_failure_named(result, 'Permission was denied', 'preparing the working directory')
        self.assertNotIn('pg_dump', self.calls_text())

    def test_names_a_full_disk_instead_of_a_running_backup(self):
        self.stub('mktemp', "echo \"mktemp: failed to create directory via template '$2': No space left on device\" >&2; exit 1")
        result = self.server('send')
        self.assert_failure_named(result, 'The disk is full', 'preparing the working directory')
        self.assertNotIn('pg_dump', self.calls_text())

    def test_names_a_full_disk_during_the_dump(self):
        self.stub('pg_dump', 'echo "pg_dump: error: could not write to output file: No space left on device" >&2; exit 1')
        result = self.server('send')
        self.assert_failure_named(result, 'The disk is full', 'dumping the database')
        self.assertEqual(list(self.work.glob('run.*')), [])

    def test_quotes_the_tools_error_without_connection_details(self):
        self.stub('pg_dump', (
            'echo "pg_dump: error: connection to server at \\"db.internal.test\\" (10.1.2.3), port 5432 failed: '
            'FATAL:  password authentication failed for user \\"u\\"" >&2; '
            'echo "tried postgres://u:$PGPASSWORD@db.internal.test/2anki host=db.internal.test password=$PGPASSWORD" >&2; '
            'echo "the password was $PGPASSWORD" >&2; exit 1'
        ))
        result = self.server('send')
        self.assert_failure_named(result, 'password authentication failed', 'dumping the database')
        mail = self.mail.read_text()
        for detail in ('db.internal.test', '10.1.2.3', 'postgres://'):
            self.assertNotIn(detail, mail)
        self.assertNotIn(DB_PASSWORD.encode(), result.stderr)

    def test_an_oversized_dump_reported_by_the_backup_machine_alerts(self):
        result = self.server('too-large')
        self.assertNotEqual(result.returncode, 0)
        self.assert_alerted('larger than the limit')
        self.assertIn('BACKUP_MAX_BYTES', self.mail.read_text())
        self.assertNotIn('pg_dump', self.calls_text())

    def test_removes_the_plain_dump_of_a_killed_run(self):
        leftover = self.leave_a_killed_run()
        self.server('send')
        self.assertFalse(leftover.exists())

    def test_cleans_up_and_alerts_when_the_connection_is_lost(self):
        read_end, write_end = os.pipe()
        os.close(read_end)
        env = {
            'PATH': f'{self.bin}:/usr/bin:/bin:/sbin',
            'HOME': str(self.root),
            'BACKUP_ENV_FILE': str(self.env_file),
            'BACKUP_PUBLIC_KEY': str(self.key),
            'BACKUP_WORK_ROOT': str(self.work),
            'BACKUP_STATE_DIR': str(self.state),
            'SSH_ORIGINAL_COMMAND': 'send',
        }
        result = subprocess.run(['bash', str(SERVER), 'ssh'], env=env, stdout=write_end, stderr=write_end)
        os.close(write_end)
        self.assertNotEqual(result.returncode, 0)
        self.assert_alerted('sending the dump')
        self.assertEqual(list(self.work.glob('run.*')), [])

    def test_uses_the_last_value_when_a_setting_is_repeated(self):
        with self.env_file.open('a') as handle:
            handle.write('DATABASE_URL=postgres://u:newer@localhost:5432/2anki\n')
        self.server('send')
        self.assertIn('|newer|', self.pg_env.read_text())

    def test_alerts_without_a_database_url(self):
        self.env_file.write_text('BACKUP_ALERT_EMAIL=ops@example.test\n')
        self.assertNotEqual(self.server('send').returncode, 0)
        self.assert_alerted('reading configuration')
        self.assertNotIn('pg_dump', self.calls_text())

    def test_prints_no_part_of_a_password_it_cannot_parse(self):
        self.env_file.write_text(self.env_file.read_text().replace(DB_PASSWORD, 'topsecret/rest'))
        result = self.server('send')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b'topsecret', result.stdout + result.stderr)
        self.assert_alerted('reading configuration')

    def test_prints_no_password(self):
        self.stub('gpg', 'exit 2')
        result = self.server('send')
        self.assertNotIn(DB_PASSWORD.encode(), result.stdout + result.stderr)

    def test_refuses_to_run_without_an_alert_address(self):
        self.env_file.write_text(self.env_file.read_text().replace('BACKUP_ALERT_EMAIL', 'OTHER'))
        self.assertNotEqual(self.server('send').returncode, 0)
        self.assertNotIn('pg_dump', self.calls_text())

    def test_alerts_without_the_public_key(self):
        self.key.unlink()
        self.assertNotEqual(self.server('send').returncode, 0)
        self.assert_alerted('reading configuration')
        self.assertNotIn('pg_dump', self.calls_text())


class CheckTest(BackupTest):
    def stored_hours_ago(self, hours):
        self.state.mkdir(exist_ok=True)
        (self.state / 'last-stored').write_text(str(int(time.time()) - hours * 3600))

    def check(self):
        return self.run_script(SERVER, 'check')

    def test_is_quiet_after_a_recent_dump(self):
        self.stored_hours_ago(30)
        self.assertEqual(self.check().returncode, 0)
        self.assertFalse(self.mail.exists())

    def test_emails_when_the_last_dump_is_too_old(self):
        self.stored_hours_ago(40)
        self.assertNotEqual(self.check().returncode, 0)
        self.assert_alerted('last 36 hours')

    def test_emails_when_no_dump_was_ever_stored(self):
        self.assertNotEqual(self.check().returncode, 0)
        self.assert_alerted('last 36 hours')

    def test_removes_the_plain_dump_of_a_killed_run(self):
        self.stored_hours_ago(1)
        leftover = self.leave_a_killed_run()
        self.check()
        self.assertFalse(leftover.exists())

    def test_leaves_a_running_backup_alone(self):
        self.stored_hours_ago(1)
        running = self.leave_a_killed_run()
        self.assertEqual(self.run_script(SERVER, 'check', FAKE_LOCKED='1').returncode, 0)
        self.assertTrue(running.exists())

    def test_a_sent_dump_that_was_never_stored_still_emails(self):
        self.server('send')
        self.assertNotEqual(self.check().returncode, 0)
        self.assert_alerted('last 36 hours')


if __name__ == '__main__':
    unittest.main()
