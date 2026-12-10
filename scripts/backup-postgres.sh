#!/bin/bash
# Encrypted Postgres backup, fetched every night by a machine outside this box
# (scripts/backup-pull.sh). Setup and restore: Documentation/deploy/database-backup.md
#
# This box only holds the public key, so a stored dump cannot be read here or
# on the machine that keeps it. The private key stays with the owner.
#
# Modes:
#   ssh    the forced command of the fetching machine's key. Accepts only
#          "send" (one line "<sha256> <bytes>", then the encrypted dump),
#          "confirm <sha256>" once that dump is stored and checked, and
#          "too-large" when that machine refused a dump over its size limit,
#          which emails the owner.
#   check  run daily from cron here. Emails when no dump has been confirmed for
#          MAX_AGE_HOURS, which also covers the other machine being off, and
#          removes the plain dump a killed run left behind.
#
# Needs BACKUP_ALERT_EMAIL (in the environment or the .env) and the public key
# at BACKUP_PUBLIC_KEY.
set -euo pipefail

ENV_FILE="${BACKUP_ENV_FILE:-$HOME/src/github.com/2anki/2anki.net/.env}"
PUBLIC_KEY="${BACKUP_PUBLIC_KEY:-$HOME/.config/2anki-backup/public.asc}"
WORK_ROOT="${BACKUP_WORK_ROOT:-$HOME/.cache/2anki-backup}"
ALERT_TO="${BACKUP_ALERT_EMAIL:-}"
STATE_DIR="${BACKUP_STATE_DIR:-$HOME/.local/state/2anki-backup}"
MAX_AGE_HOURS=36
# Cron's PATH is only /usr/bin:/bin; sendmail lives elsewhere.
export PATH="$PATH:/usr/sbin"

# A lost connection must reach finish as a failed write, not kill the script
# before it can clean up and send the email.
trap '' PIPE
trap 'exit 1' HUP INT TERM

stage="starting"
problem=""
work_dir=""

alert() {
  [ -n "$ALERT_TO" ] || return 0
  printf 'To: %s\nSubject: 2anki database backup failed\n\n%s\nHost: %s\n' \
    "$ALERT_TO" "${problem:-The database backup stopped while $stage.}" "$(hostname)" | sendmail -t ||
    echo "could not send the failure email" >&2
}

finish() {
  local status=$?
  [ -z "$work_dir" ] || rm -rf "$work_dir" || true
  if [ "$status" -ne 0 ]; then
    alert
    echo "${problem:-the backup stopped while $stage}" >&2 || true
  fi
  exit "$status"
}
trap finish EXIT

env_value() {
  local line
  line="$(grep -E "^(export )?$1=" "$ENV_FILE" | tail -1 | tr -d '\r')" || return 1
  [ -n "$line" ] || return 1
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  printf '%s' "$line"
}

# Passed through the environment and split up, so the password never appears
# in a process listing. Python's errors can quote part of it, so they are dropped.
read_connection() {
  DATABASE_URL="$1" python3 -c '
import os
import urllib.parse as parse
url = parse.urlsplit(os.environ["DATABASE_URL"])
print(parse.unquote(url.username or ""))
print(parse.unquote(url.password or ""))
print(url.hostname or "")
print(url.port or 5432)
print(url.path.lstrip("/"))
' 2>/dev/null
}

LOCK_HELD=75

# Returns LOCK_HELD only when another run holds the lock. Any other failure
# leaves the tool's own error text in lock_error.
lock_work_root() {
  lock_error="$(mkdir -p "$WORK_ROOT" 2>&1 && touch "$WORK_ROOT/lock" 2>&1)" || return 1
  exec 9>>"$WORK_ROOT/lock"
  lock_error="$(flock --nonblock --conflict-exit-code "$LOCK_HELD" 9 2>&1)"
}

# The alert email may quote a tool's error, so connection details and the
# password are taken out first.
redact() {
  local text="$1"
  [ -z "${PGPASSWORD:-}" ] || text="${text//"$PGPASSWORD"/[hidden]}"
  printf '%s\n' "$text" | sed -E \
    -e 's#[[:alpha:]][[:alnum:]+.-]*://[^[:space:]]*#[hidden]#g' \
    -e 's#(server at|socket|host) "[^"]*"( \([^)]*\))?#\1 [hidden]#g' \
    -e 's#(password|passfile|user|host|hostaddr|port|dbname|service)=[^[:space:]]*#\1=[hidden]#g' \
    -e '/^[[:space:]]*$/d' | tail -n 3 | cut -c 1-300
}

fail_with() {
  local details
  details="$(redact "$1")"
  case "$1" in
    *"No space left on device"* | *"Disk quota exceeded"*)
      problem="The disk is full, so the backup stopped while $stage." ;;
    *"Permission denied"* | *"Operation not permitted"* | *"Read-only file system"*)
      problem="Permission was denied, so the backup stopped while $stage." ;;
    *)
      problem="The backup stopped while $stage." ;;
  esac
  [ -z "$details" ] || printf -v problem '%s\n\n%s' "$problem" "$details"
  exit 1
}

run() {
  local errors
  if errors="$("$@" 2>&1 >/dev/null)"; then
    [ -z "$errors" ] || redact "$errors" >&2
    return 0
  fi
  fail_with "$errors"
}

# awk reads to the end: grep -q would exit at the match and kill pg_restore
# with SIGPIPE, which pipefail reports as a failed backup.
lists_the_users_table() {
  pg_restore --list "$1" | awk '/TABLE DATA public users/{found=1} END{exit !found}'
}

# A run killed outright leaves its plain dump behind; never let one linger.
# Only call this while holding the lock.
remove_leftovers() {
  rm -rf "$WORK_ROOT"/run.*
}

send_dump() {
  stage="reading configuration"
  [ -f "$PUBLIC_KEY" ] || { echo "no public key at $PUBLIC_KEY" >&2; exit 1; }
  {
    read -r PGUSER
    read -r PGPASSWORD
    read -r PGHOST
    read -r PGPORT
    read -r PGDATABASE
  } < <(read_connection "$(env_value DATABASE_URL)")
  [ -n "$PGDATABASE" ] || { echo "no database name in DATABASE_URL" >&2; exit 1; }
  export PGUSER PGPASSWORD PGHOST PGPORT PGDATABASE

  stage="preparing the working directory"
  local lock_status=0 created errors
  lock_work_root || lock_status=$?
  if [ "$lock_status" -eq "$LOCK_HELD" ]; then
    problem="Another backup is already running, so this one did not start."
    exit 1
  fi
  [ "$lock_status" -eq 0 ] || fail_with "$lock_error"
  remove_leftovers
  created="$(mktemp -d "$WORK_ROOT/run.XXXXXX" 2>&1)" || fail_with "$created"
  work_dir="$created"
  local dump="$work_dir/dump" encrypted="$work_dir/dump.gpg" sum size

  stage="dumping the database"
  run nice pg_dump --format=custom --no-owner --file="$dump"

  stage="checking the dump can be read"
  run lists_the_users_table "$dump"

  stage="encrypting the dump"
  run gpg --batch --yes --no-tty --trust-model always \
    --recipient-file "$PUBLIC_KEY" --output "$encrypted" --encrypt "$dump"
  rm -f "$dump"

  stage="sending the dump"
  sum="$(sha256sum "$encrypted" | cut -d ' ' -f 1)"
  size="$(wc -c <"$encrypted" | tr -d ' ')"
  printf '%s\n' "$sum" >"$STATE_DIR/last-sent"
  printf '%s %s\n' "$sum" "$size"
  { errors="$(cat "$encrypted" 2>&1 >&3)"; } 3>&1 || fail_with "$errors"
}

report_too_large() {
  stage="fetching the dump"
  problem="The backup machine refused the dump because it is larger than the limit set there (BACKUP_MAX_BYTES). Check why the dump grew, then raise the limit on the backup machine (Documentation/deploy/database-backup.md)."
  exit 1
}

confirm_stored() {
  stage="confirming the stored dump"
  [ "$1" = "$(cat "$STATE_DIR/last-sent")" ] ||
    { echo "that is not the dump sent last" >&2; exit 1; }
  date -u +%s >"$STATE_DIR/last-stored"
}

check_age() {
  stage="checking for a recent backup"
  local stored now
  if lock_work_root; then remove_leftovers; fi
  stored="$(cat "$STATE_DIR/last-stored" 2>/dev/null || echo 0)"
  now="$(date -u +%s)"
  problem="No database backup has been stored in the last $MAX_AGE_HOURS hours. Check that the backup machine is on."
  [ $((now - stored)) -le $((MAX_AGE_HOURS * 3600)) ]
}

umask 077
mkdir -p "$STATE_DIR"
[ -n "$ALERT_TO" ] || ALERT_TO="$(env_value BACKUP_ALERT_EMAIL || true)"
[ -n "$ALERT_TO" ] || { echo "BACKUP_ALERT_EMAIL is not set" >&2; exit 1; }

request=""
[ "${1:-}" != ssh ] || request="${SSH_ORIGINAL_COMMAND:-}"

if [ "${1:-}" = check ]; then
  check_age
elif [ "$request" = send ]; then
  send_dump
elif [[ "$request" =~ ^confirm\ ([0-9a-f]{64})$ ]]; then
  confirm_stored "${BASH_REMATCH[1]}"
elif [ "$request" = too-large ]; then
  report_too_large
else
  trap - EXIT
  echo "refused: only send, confirm and too-large are accepted" >&2
  exit 2
fi
