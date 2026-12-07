# Database backup

A machine outside production fetches an encrypted dump of the database every night. Production cannot reach that machine, so a break-in on production cannot delete the dumps. The machine cannot read them either: production encrypts each dump with a public key, and only the owner has the private key.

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
gpg --armor --export-secret-keys "2anki database backup" > private.asc
```

`private.asc` goes in a password manager, then off the disk. Without it and the passphrase no dump can be opened.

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

Debian, with a user `dbbackup` that has no password, its own SSH key, and production's host key in `known_hosts` (compare the fingerprint first). Put `backup-pull.sh` at `/usr/local/bin/2anki-backup-pull`; it is a copy, so install it again when the script changes.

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

## Restore

On a computer with the private key and PostgreSQL 14 or newer:

```bash
scp root@<backup machine>:/home/dbbackup/dumps/daily-Mon.dump.gpg .
gpg --output dump --decrypt daily-Mon.dump.gpg
createdb 2anki_restored
pg_restore --no-owner --dbname 2anki_restored dump
```

Try a restore after setup and again after any change to the scripts. Delete the restored database and the plain `dump` file afterwards: they hold everyone's data unencrypted.
