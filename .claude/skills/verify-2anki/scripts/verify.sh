#!/usr/bin/env bash
# verify-2anki: launch, doctor and clean up a local 2anki stack for driving.
#
#   verify.sh launch    start server (:2020) and web (:3000), wait until usable
#   verify.sh doctor    read-only: is the running instance ours and worth driving
#   verify.sh cleanup   stop only the process groups launch started
#   verify.sh run-dir   print the current run directory
#   verify.sh check-env ENV_FILE [CHECKOUT_ENV]  resolve the server's database host; refuse unless local
#
# Everything a run produces lives in one run directory:
#   <run>/state/      process group records (removed by cleanup)
#   <run>/evidence/   logs, screenshots, network and console captures, decks (kept)
# Default root: ${VERIFY_2ANKI_HOME:-$HOME/.cache/verify-2anki}/runs/<UTC stamp>.
# Linux only: needs ss, setsid and /proc.

set -euo pipefail

SERVER_PORT=2020
WEB_PORT=3000
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
HOME_DIR="${VERIFY_2ANKI_HOME:-$HOME/.cache/verify-2anki}"
CURRENT_LINK="$HOME_DIR/current"

say() { printf '[verify-2anki] %s\n' "$*"; }
fail() { printf '[verify-2anki] FAIL: %s\n' "$*" >&2; exit 1; }

require_linux_tools() {
  [ "$(uname -s)" = "Linux" ] || fail "verify.sh runs on Linux only (ss, setsid, /proc)"
  local tool
  for tool in ss setsid curl python3 ps; do
    command -v "$tool" > /dev/null || fail "missing $tool; the port and process guards cannot run without it"
  done
}

main_checkout() {
  local common
  common="$(git -C "$ROOT_DIR" rev-parse --path-format=absolute --git-common-dir)"
  dirname "$common"
}

resolve_env_file() {
  if [ -n "${VERIFY_ENV_FILE:-}" ]; then
    printf '%s\n' "$VERIFY_ENV_FILE"
  elif [ -f "$ROOT_DIR/.env" ]; then
    printf '%s\n' "$ROOT_DIR/.env"
  else
    printf '%s\n' "$(main_checkout)/.env"
  fi
}

refuse_unsafe_env() {
  local env_file="$1" checkout_env="$2"
  [ -f "$env_file" ] || fail "no env file at $env_file; set VERIFY_ENV_FILE"
  (cd "$ROOT_DIR" && pnpm exec tsx --env-file="$env_file" "$SCRIPT_DIR/env_guard.mjs" "$checkout_env") \
    || fail "refusing to launch; fix the env named above"
}

resolve_python() {
  local candidate
  if [ -n "${PYTHON:-}" ]; then
    [ -x "$PYTHON" ] || fail "PYTHON=$PYTHON is not an executable; unset it to use the create_deck venv"
    printf '%s\n' "$PYTHON"
    return
  fi
  for candidate in "$ROOT_DIR/create_deck/venv/bin/python3" "$(main_checkout)/create_deck/venv/bin/python3"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return
    fi
  done
  printf '\n'
}

port_pid() {
  ss -ltnpH "sport = :$1" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -n 1
}

port_in_use() {
  [ -n "$(ss -ltnH "sport = :$1" 2>/dev/null)" ]
}

run_dir() {
  [ -L "$CURRENT_LINK" ] || fail "no current run; start one with: verify.sh launch"
  readlink -f "$CURRENT_LINK"
}

process_start() {
  ps -o lstart= -p "$1" 2>/dev/null | tr -s ' '
}

record_group() {
  local pgid="$1" file="$2"
  printf '%s\n%s\n' "$pgid" "$(process_start "$pgid")" > "$file"
}

recorded_group() {
  local file="$1" pgid started
  [ -f "$file" ] || return 1
  pgid="$(sed -n 1p "$file")"
  started="$(sed -n 2p "$file")"
  [[ "$pgid" =~ ^[0-9]+$ ]] && [ "$pgid" -gt 1 ] || return 1
  [ -n "$started" ] && [ "$(process_start "$pgid")" = "$started" ] || return 1
  printf '%s\n' "$pgid"
}

group_alive() {
  [[ "${1:-}" =~ ^[0-9]+$ ]] && [ "$1" -gt 1 ] && kill -0 -- "-$1" 2>/dev/null
}

group_owns_port() {
  local pgid="$1" port="$2" pid
  pid="$(port_pid "$port")"
  [ -n "$pid" ] && [ "$(ps -o pgid= -p "$pid" | tr -d ' ')" = "$pgid" ]
}

wait_for() {
  local label="$1" seconds="$2"
  shift 2
  local waited=0
  until "$@"; do
    sleep 1
    waited=$((waited + 1))
    if [ "$waited" -ge "$seconds" ]; then
      fail "$label not ready after ${seconds}s"
    fi
  done
  say "$label ready after ${waited}s"
}

server_booted() {
  grep -q 'Ankify polling worker scheduled' "$1/evidence/server.log"
}

server_ready() {
  if ! recorded_group "$1/state/server.pgid" > /dev/null; then
    tail -n 40 "$1/evidence/server.log" >&2
    fail "server exited during boot; log: $1/evidence/server.log"
  fi
  server_booted "$1"
}

web_ready() {
  curl -fsS "http://localhost:$WEB_PORT/" 2>/dev/null | grep -q 'id="root"'
}

launch() {
  local env_file python run
  env_file="$(resolve_env_file)"
  refuse_unsafe_env "$env_file" "$ROOT_DIR/.env"
  python="$(resolve_python)"
  [ -n "$python" ] || fail "no create_deck venv python found; set PYTHON to a python with the anki package"
  require_linux_tools
  if [ -L "$CURRENT_LINK" ] && [ -f "$(readlink -f "$CURRENT_LINK")/state/server.pgid" ]; then
    fail "a run is still active at $(readlink -f "$CURRENT_LINK"); run verify.sh cleanup first"
  fi
  local port
  for port in "$SERVER_PORT" "$WEB_PORT"; do
    if port_in_use "$port"; then
      fail "port $port is taken by pid $(port_pid "$port"), not by this run. Refusing to double-drive a shared instance; the vite proxy is fixed to :$SERVER_PORT so only one stack runs per machine."
    fi
  done

  run="$HOME_DIR/runs/$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$run/state" "$run/evidence"
  ln -sfn "$run" "$CURRENT_LINK"
  {
    printf 'root=%s\n' "$ROOT_DIR"
    printf 'head=%s\n' "$(git -C "$ROOT_DIR" rev-parse HEAD)"
    printf 'env_file=%s\n' "$env_file"
    printf 'python=%s\n' "$python"
  } > "$run/evidence/run.txt"

  say "run dir: $run"
  (
    cd "$ROOT_DIR"
    LOCAL_DEV=true PYTHON="$python" VERIFY_2ANKI_DB_LOG="$run/evidence/db-connections.jsonl" \
      setsid pnpm exec tsx --import "file://$SCRIPT_DIR/db_tripwire.mjs" --env-file="$env_file" src/server.ts \
      > "$run/evidence/server.log" 2>&1 < /dev/null &
    record_group "$!" "$run/state/server.pgid"
  )
  (
    cd "$ROOT_DIR/web"
    BROWSER=none setsid pnpm exec vite --port "$WEB_PORT" --strictPort \
      > "$run/evidence/web.log" 2>&1 < /dev/null &
    record_group "$!" "$run/state/web.pgid"
  )

  wait_for "server (migrations + background jobs)" 180 server_ready "$run"
  wait_for "web (vite on :$WEB_PORT)" 120 web_ready
  doctor
}

check() {
  local label="$1"
  shift
  if "$@"; then
    printf '  ok    %s\n' "$label"
  else
    printf '  FAIL  %s\n' "$label"
    DOCTOR_FAILED=1
  fi
}

json_has() {
  curl -fsS "$1" 2>/dev/null | grep -q "$2"
}

http_status_is() {
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$1")" = "$2" ]
}

signed_out_locals() {
  curl -fsS "http://localhost:$WEB_PORT/api/users/debug/locals" 2>/dev/null | python3 -I -c '
import json, sys
body = json.load(sys.stdin)
sys.exit(0 if "features" in body and not (body.get("user") or {}).get("id") else 1)
'
}

cwd_is_root() {
  local pid
  pid="$(port_pid "$SERVER_PORT")"
  [ -n "$pid" ] && [ "$(readlink -f "/proc/$pid/cwd")" = "$ROOT_DIR" ]
}

db_connections_local() {
  local log="$1/evidence/db-connections.jsonl"
  [ -s "$log" ] && python3 -I -c '
import json, sys
entries = [json.loads(line) for line in open(sys.argv[1]) if line.strip()]
connected = [entry for entry in entries if entry.get("event") == "connected"]
refused = [entry for entry in entries if entry.get("event") != "connected"]
sys.exit(0 if connected and not refused else 1)
' "$log"
}

python_has_anki() {
  "$(sed -n 's/^python=//p' "$1/evidence/run.txt")" -I -c 'import anki' 2>/dev/null
}

doctor() {
  require_linux_tools
  local run server_pgid web_pgid
  run="$(run_dir)"
  [ -f "$run/state/server.pgid" ] || fail "run $run was cleaned up; launch a new one"
  server_pgid="$(recorded_group "$run/state/server.pgid" || true)"
  web_pgid="$(recorded_group "$run/state/web.pgid" || true)"
  DOCTOR_FAILED=0
  say "doctor for $run"
  check "server process group ${server_pgid:-?} is the one launch started and is alive" group_alive "$server_pgid"
  check "web process group ${web_pgid:-?} is the one launch started and is alive" group_alive "$web_pgid"
  check ":$SERVER_PORT is owned by this run's server" group_owns_port "$server_pgid" "$SERVER_PORT"
  check ":$WEB_PORT is owned by this run's web" group_owns_port "$web_pgid" "$WEB_PORT"
  check "server runs from $ROOT_DIR" cwd_is_root
  check "boot finished (migrations applied)" server_booted "$run"
  check "GET /api/health ok" json_has "http://localhost:$SERVER_PORT/api/health" '"ok":true'
  check "GET /api/health/db 200" http_status_is "http://localhost:$SERVER_PORT/api/health/db" 200
  check "web proxy reaches the server (/api/health via :$WEB_PORT)" json_has "http://localhost:$WEB_PORT/api/health" '"ok":true'
  check "signed-out locals probe answers with features and no user id" signed_out_locals
  check "SPA shell served on :$WEB_PORT" web_ready
  check "create_deck python imports anki" python_has_anki "$run"
  check "every database connection the server opened was local (db-connections.jsonl)" db_connections_local "$run"
  if [ "$DOCTOR_FAILED" = "0" ]; then
    say "doctor: instance is worth driving"
  else
    fail "doctor found problems; read $run/evidence/server.log and web.log"
  fi
}

stop_group() {
  local name="$1" run="$2" pgid waited=0
  [ -f "$run/state/$name.pgid" ] || return 0
  if pgid="$(recorded_group "$run/state/$name.pgid")"; then
    kill -TERM -- "-$pgid" 2>/dev/null || true
    while group_alive "$pgid" && [ "$waited" -lt 10 ]; do
      sleep 1
      waited=$((waited + 1))
    done
    if group_alive "$pgid" && recorded_group "$run/state/$name.pgid" > /dev/null; then
      kill -KILL -- "-$pgid" 2>/dev/null || true
    fi
    say "stopped $name (process group $pgid)"
  else
    say "$name: recorded group is gone or was reused by another process; nothing killed"
  fi
  rm -f "$run/state/$name.pgid"
}

cleanup() {
  require_linux_tools
  local run
  run="$(run_dir)"
  stop_group web "$run"
  stop_group server "$run"
  rmdir "$run/state" 2>/dev/null || true
  local port
  for port in "$SERVER_PORT" "$WEB_PORT"; do
    if port_in_use "$port"; then
      say "warning: port $port still listening (pid $(port_pid "$port")); it is not ours, left alone"
    fi
  done
  say "evidence kept at $run/evidence"
  ls -1 "$run/evidence"
}

case "${1:-}" in
  launch) launch ;;
  doctor) doctor ;;
  cleanup) cleanup ;;
  run-dir) run_dir ;;
  check-env)
    [ -n "${2:-}" ] || fail "usage: verify.sh check-env ENV_FILE [CHECKOUT_ENV]"
    refuse_unsafe_env "$2" "${3:-$ROOT_DIR/.env}"
    say "env is local"
    ;;
  *)
    sed -n '2,14p' "$0"
    exit 2
    ;;
esac
