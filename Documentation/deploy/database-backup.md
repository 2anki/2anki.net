# Database backup

A machine outside production fetches an encrypted dump of the database every night. Production cannot reach that machine, so a break-in on production cannot delete the dumps at once. The machine cannot read them either: production encrypts each dump with a public key, and only the owner has the private key.

What this does not cover: someone who controls production unnoticed can send useless dumps, which replace the daily ones within a week and the monthly ones within three months. After a break-in, stop the timer on the backup machine first. Someone who controls the backup machine can delete the dumps and still confirm them, so no email comes.

| Where | What |
| --- | --- |
| Production | `scripts/backup-postgres.sh` dumps, checks, encrypts and sends. A daily `check` emails when no dump was confirmed as stored in the last 36 hours |
| Backup machine | `scripts/backup-pull.sh` fetches, checks the size and checksum, stores the dump and confirms it |

Kept: one dump per weekday, and the first dump of each month for the three newest months. Uploaded files and decks are in object storage and are not part of this.

## Encryption key

The owner makes the key on their own computer and picks the passphrase:

```bash
gpg --quick-generate-key "2anki database backup" default default never
gpg --armor --export "2anki database backup" > public.asc
gpg --armor --export-secret-keys "2anki database backup" | pbcopy
```

The last command puts the private key on the clipboard (macOS). It goes in a password manager with the passphrase, and the clipboard is cleared after. The key also stays in the owner's own keyring. Without the key and the passphrase no dump can be opened.

## Production

1. Put `public.asc` at `~/.config/2anki-backup/public.asc`.
2. Add `BACKUP_ALERT_EMAIL=<address>` to the app's `.env`.
3. Add the backup machine's key to `~/.ssh/authorized_keys`, on one line:

   ```
   restrict,command="$HOME/src/github.com/2anki/2anki.net/scripts/backup-postgres.sh ssh" ssh-ed25519 <key> 2anki-backup
   ```

   `restrict` turns off the terminal and all forwarding, and the forced command accepts only `send` and `confirm <sha256>`.
4. Add the daily check to cron: `0 8 * * * $HOME/src/github.com/2anki/2anki.net/scripts/backup-postgres.sh check`

## Backup machine

Debian, with a user `dbbackup` that cannot sign in with a password, its own SSH key, and production's host key in `known_hosts` (compare the fingerprint first). Put `backup-pull.sh` at `/usr/local/bin/2anki-backup-pull`; it is a copy, so install it again when the script changes.

`/etc/systemd/system/2anki-backup.service`:

```ini
[Unit]
Description=Fetch the 2anki database dump
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=dbbackup
Environment=BACKUP_REMOTE=<user>@<production host>
ExecStart=/usr/local/bin/2anki-backup-pull
TimeoutStartSec=2h
```

`/etc/systemd/system/2anki-backup.timer` (`Persistent` runs a missed night when the machine is back on):

```ini
[Unit]
Description=Fetch the 2anki database dump every night

[Timer]
OnCalendar=*-*-* 02:30:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
```

Then run `systemctl daemon-reload`, `systemctl start 2anki-backup.service` for the first dump, and `systemctl enable --now 2anki-backup.timer`.

## Restore

Restore into a throwaway database server first, as a role with no special rights. A dump runs SQL as it is restored, and as a superuser that SQL could run commands on the computer. On a computer with the private key (on a new one, `gpg --import` it first) and PostgreSQL 14 or newer, list the dumps and pick the newest good one:

```bash
ssh root@<backup machine> ls -lt /home/dbbackup/dumps
scp root@<backup machine>:/home/dbbackup/dumps/<file>.dump.gpg .

initdb --pgdata /tmp/2anki-restore --username admin --auth trust
pg_ctl --pgdata /tmp/2anki-restore --wait --log /tmp/2anki-restore/log --options "-k /tmp/2anki-restore -c listen_addresses=" start
createuser --host /tmp/2anki-restore --username admin restore
createdb --host /tmp/2anki-restore --username admin --owner restore restored
gpg --decrypt <file>.dump.gpg | pg_restore --host /tmp/2anki-restore --username restore --no-owner --no-acl --dbname restored
psql --host /tmp/2anki-restore --username restore restored --command 'select count(*), max(created_at) from users'
```

The plain dump file is never written to disk, but the restored database holds everyone's data unencrypted. Delete it when you are done:

```bash
pg_ctl --pgdata /tmp/2anki-restore --mode immediate stop
rm -rf /tmp/2anki-restore
```

`--no-acl` leaves out the grants, because the throwaway server does not have the roles they name. For a real recovery, check the restored data this way first. Then load the same file into the new production database, create the read-only role again and run `scripts/prod-readonly-grants.sql`. Try a restore after setup and after any change to the scripts.
