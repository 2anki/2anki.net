#!/bin/bash
# Fetches the encrypted database dump from the production box and keeps it.
# Runs on a machine outside production, as its own user, from a nightly timer.
# Setup and restore: Documentation/deploy/database-backup.md
#
# Keeps one dump per weekday, overwritten a week later, and the first dump of
# each month for the newest KEEP_MONTHS months. Older monthly dumps are removed,
# so a deleted account's data is gone from every dump within that many months.
#
# A failure needs no mail from here: production emails the owner when no dump
# has been confirmed in time.
set -euo pipefail
# Weekday names are part of the file names.
export LC_ALL=C

REMOTE="${BACKUP_REMOTE:?set BACKUP_REMOTE to user@host}"
SSH_KEY="${BACKUP_SSH_KEY:-$HOME/.ssh/id_ed25519}"
STORE="${BACKUP_STORE:-$HOME/dumps}"
KEEP_MONTHS=3

remote() {
  ssh -i "$SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o ConnectTimeout=30 -o ServerAliveInterval=30 "$REMOTE" "$1"
}

umask 077
mkdir -p "$STORE"
exec 9>"$STORE/.lock"
flock --nonblock 9 || { echo "another fetch is running" >&2; exit 1; }
incoming="$STORE/.incoming"
header="$STORE/.header"
trap 'rm -f "$incoming" "$header"' EXIT

remote send | {
  IFS= read -r -n 100 line
  printf '%s\n' "$line" >"$header"
  cat >"$incoming"
}

line="$(cat "$header")"
[[ "$line" =~ ^([0-9a-f]{64})\ ([0-9]+)$ ]] || { echo "unexpected answer from production" >&2; exit 1; }
sum="${BASH_REMATCH[1]}"
size="${BASH_REMATCH[2]}"
[ "$(wc -c <"$incoming" | tr -d ' ')" = "$size" ] || { echo "the dump arrived cut short" >&2; exit 1; }
[ "$(sha256sum "$incoming" | cut -d ' ' -f 1)" = "$sum" ] || { echo "the dump arrived damaged" >&2; exit 1; }
sync "$incoming"

daily="$STORE/daily-$(date -u +%a).dump.gpg"
this_month="$(date -u +%Y-%m)"
monthly="$STORE/monthly-$this_month.dump.gpg"
mv -f "$incoming" "$daily"
# A hard link: the weekday file is replaced by a rename, so this copy stays.
[ -e "$monthly" ] || ln "$daily" "$monthly"

# With KEEP_MONTHS=3 in 2026-12, 2026-10 is the oldest month kept.
index=$((10#${this_month%-*} * 12 + 10#${this_month#*-} - KEEP_MONTHS))
oldest="$(printf '%04d-%02d' $((index / 12)) $((index % 12 + 1)))"
for file in "$STORE"/monthly-*.dump.gpg; do
  month="$(basename "$file" .dump.gpg)"
  month="${month#monthly-}"
  if [[ "$month" =~ ^[0-9]{4}-[0-9]{2}$ && "$month" < "$oldest" ]]; then
    rm -f "$file"
  fi
done

sync "$STORE"
remote "confirm $sum"
echo "stored $(basename "$daily"), $size bytes"
