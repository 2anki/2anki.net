#!/usr/bin/env bash
#
# Blue-green cutover for 2anki.net — zero-downtime deploys without dropping
# in-flight requests. See Documentation/deploy/blue-green.md for the rollout
# plan, the manual Apache setup this pairs with, and the first-run bootstrap.
#
# .github/workflows/deploy.2anki.net.yml runs this on every deploy. It assumes
# the repo is already built (`pnpm build`) and GIT_SHA is exported.
#
# Set DRY_RUN=1 to print every privileged/destructive action instead of running
# it (used for the local docker / staging dry-run).
set -euo pipefail

SERVER_DIR="${SERVER_DIR:-$HOME/src/github.com/2anki/2anki.net}"
STATE_FILE="${DEPLOY_COLOR_FILE:-$HOME/.deploy_color}"
UPSTREAM_CONF="${UPSTREAM_CONF:-/etc/apache2/conf-2anki-upstream.conf}"
WS_UPSTREAM_CONF="${WS_UPSTREAM_CONF:-/etc/apache2/conf-2anki-ws-upstream.conf}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-$HOME/.2anki-deploy.lock}"
ECOSYSTEM="${ECOSYSTEM:-$SERVER_DIR/ecosystem.blue-green.config.js}"
PUBLIC_HEALTH_URL="${PUBLIC_HEALTH_URL:-https://2anki.net/api/version}"
HEALTH_PATH="/api/version"
UPLOADS_PATH="/api/version/uploads-in-progress"
# Seconds to let Apache's pre-reload worker children — which `apachectl graceful`
# keeps alive on the OLD config until they finish their current request — drain
# against the still-live old color before we kill it. Without this pause the old
# color disappears while those children are still proxying to its port, and they
# return 503 (AH00957 "Connection refused") to whoever they were serving.
OLD_COLOR_DRAIN_SECONDS="${OLD_COLOR_DRAIN_SECONDS:-15}"
# An upload converts inside the request, and a stopping process gives it about 83
# seconds. So the old color keeps running until its uploads are done, up to this
# many seconds after the new color started. The ceiling is the new color's sweep
# of orphaned jobs ten minutes after its boot (scheduleInterruptedJobSweep.ts):
# the old color has to be gone before it.
OLD_COLOR_RETIRE_BY_SECONDS="${OLD_COLOR_RETIRE_BY_SECONDS:-430}"
UPLOAD_POLL_SECONDS="${UPLOAD_POLL_SECONDS:-5}"
DRY_RUN="${DRY_RUN:-0}"

: "${GIT_SHA:?GIT_SHA must be exported to the sha being deployed}"

log() { echo "[blue-green] $*" >&2; }
run() {
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: $*"
  else
    "$@"
  fi
}
# Writes stdin to a root-owned file. A dry run drains stdin first: run would
# return without reading it, and the writer could then die of SIGPIPE, which
# pipefail turns into a failed deploy (exit 141).
write_root_file() {
  if [ "$DRY_RUN" = "1" ]; then
    cat >/dev/null
    log "DRY_RUN: sudo tee $1"
  else
    sudo tee "$1" >/dev/null
  fi
}
# The spawned process's environment, one variable per line, read whole into a
# variable. Piping it into `grep -q` let grep exit on its first match while tr
# was still writing; tr then died of SIGPIPE and pipefail turned a present heap
# ceiling into a failed deploy (#5120).
DEPLOY_PROC_DIR="${DEPLOY_PROC_DIR:-/proc}"
environ_lines() { tr '\0' '\n' < "$DEPLOY_PROC_DIR/$1/environ"; }
has_heap_ceiling() { [[ "$1" == *"--max-old-space-size="* ]]; }
has_arena_cap() { [[ $'\n'"$1"$'\n' == *$'\nMALLOC_ARENA_MAX=2\n'* ]]; }
# Removes the next color and fails when its process lacks the heap ceiling or
# the arena cap. A read that fails after the readability check (the process
# exited) counts as missing, so the color is still removed.
verify_next_env() {
  local pid="$1" env
  if [ -z "$pid" ] || [ ! -r "$DEPLOY_PROC_DIR/$pid/environ" ]; then
    log "WARNING: could not read the environment of server-$NEXT — heap ceiling unverified"
    return 0
  fi
  env="$(environ_lines "$pid")" || env=''
  if has_heap_ceiling "$env"; then
    log "heap ceiling verified on server-$NEXT (pid $pid)"
  else
    log "server-$NEXT (pid $pid) started WITHOUT a heap ceiling — removing it; current color still live"
    run pm2 delete "server-$NEXT"
    return 1
  fi
  # Same check for the glibc arena cap from the ecosystem env: if pm2 drops
  # it, worker-thread recycles strand malloc arenas again and the process
  # climbs to the 12G restart (five times between 2026-08 and 2026-10).
  if has_arena_cap "$env"; then
    log "malloc arena cap verified on server-$NEXT (pid $pid)"
  else
    log "server-$NEXT (pid $pid) started WITHOUT MALLOC_ARENA_MAX=2 — removing it; current color still live"
    run pm2 delete "server-$NEXT"
    return 1
  fi
}

wait_for_sha() {
  local url="$1" actual
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: skip health check $url"
    return 0
  fi
  for _ in $(seq 1 15); do
    actual="$(curl -fsS "$url" 2>/dev/null | jq -r '.sha // empty' 2>/dev/null || echo '')"
    if [ "$actual" = "$GIT_SHA" ]; then
      log "healthy: $url (sha=$actual)"
      return 0
    fi
    sleep 2
  done
  return 1
}

uploads_in_progress() {
  curl -fsS --max-time 5 "$1" 2>/dev/null | jq -r '.uploadsInProgress' 2>/dev/null || true
}
# Returns once two reads in a row show no upload (one can be between two
# conversion steps on a single read) or the retire-by time has passed. A color
# that cannot answer counts as having none, so it is retired as usual.
wait_for_uploads() {
  local url="$1" retire_by="$2" idle_reads=0 waited_from="$SECONDS" uploads=''
  while [ "$idle_reads" -lt 2 ]; do
    if [ "$SECONDS" -ge "$retire_by" ]; then
      log "out of time for uploads on server-$CURRENT after $((SECONDS - waited_from))s (last read: ${uploads:-unreadable})"
      return 0
    fi
    uploads="$(uploads_in_progress "$url")"
    if [[ "$uploads" =~ ^[1-9][0-9]*$ ]]; then
      idle_reads=0
      log "server-$CURRENT still has $uploads upload(s) in progress"
    else
      idle_reads=$((idle_reads + 1))
    fi
    if [ "$idle_reads" -lt 2 ]; then
      sleep "$UPLOAD_POLL_SECONDS"
    fi
  done
  log "no uploads left on server-$CURRENT after $((SECONDS - waited_from))s (last read: ${uploads:-unreadable})"
}

# /api/version only proves the process booted. The smoke check proves the
# build serves what users get: each prerendered landing page with its own
# title and canonical, the app bundle, and a real deck from the sample
# conversion. #4730 served the home shell on every landing page for six days
# behind a green health check. See scripts/prod-smoke.ts.
run_smoke() {
  local base="$1"
  if [ "$DRY_RUN" = "1" ]; then
    log "DRY_RUN: smoke check $base"
    return 0
  fi
  "$SERVER_DIR/node_modules/.bin/tsx" "$SERVER_DIR/scripts/prod-smoke.ts" "$base"
}

# Apache's global Timeout (300 s) also bounds how long mod_proxy waits for the
# backend. A synchronous upload whose transfer plus conversion runs past it gets
# a 502 from Apache while Node keeps working (issue #4562: 2 to 15 a day). The
# two upload routes get their own longer backend timeout; everything else keeps
# the global value.
UPLOAD_PROXY_TIMEOUT_SECONDS="${UPLOAD_PROXY_TIMEOUT_SECONDS:-900}"

# Rewrite both Apache upstream includes to point at $1 (a port). The HTTP include
# is shared by every app vhost; the WebSocket include is referenced only by the
# live :443 vhost (Ankify /v/* proxy). Each temp file lives in the target's own
# directory so the mv is a same-filesystem rename — no half-written include is
# ever read. The caller runs `apachectl graceful` once afterwards so both apply
# together. The upload routes are listed before the catch-all because mod_proxy
# matches ProxyPass prefixes in configuration order.
swap_upstreams() {
  local port="$1"
  printf 'ProxyPass /api/upload http://127.0.0.1:%s/api/upload timeout=%s\nProxyPass /api/apkg http://127.0.0.1:%s/api/apkg timeout=%s\nProxyPass / http://127.0.0.1:%s/\nProxyPassReverse / http://127.0.0.1:%s/\n' \
    "$port" "$UPLOAD_PROXY_TIMEOUT_SECONDS" "$port" "$UPLOAD_PROXY_TIMEOUT_SECONDS" "$port" "$port" \
    | write_root_file "${UPSTREAM_CONF}.new"
  run sudo mv "${UPSTREAM_CONF}.new" "$UPSTREAM_CONF"
  printf 'RewriteEngine on\nRewriteCond %%{HTTP:Upgrade} =websocket [NC]\nRewriteRule ^/v/(.*)$ ws://127.0.0.1:%s/v/$1 [P,L]\n' \
    "$port" | write_root_file "${WS_UPSTREAM_CONF}.new"
  run sudo mv "${WS_UPSTREAM_CONF}.new" "$WS_UPSTREAM_CONF"
}

# Serialize against a concurrent deploy. To also serialize against the certbot
# renewal hook's Apache reload, point both at a shared root-writable lock path
# via DEPLOY_LOCK_FILE (see the doc).
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    log "another deploy holds $LOCK_FILE — aborting"
    exit 1
  fi
else
  log "flock unavailable — skipping deploy lock (ok for dry-run; prod has util-linux)"
fi

CURRENT="$(cat "$STATE_FILE" 2>/dev/null || echo blue)"
if [ "$CURRENT" = "blue" ]; then
  NEXT=green
  NEXT_PORT=3001
  CURRENT_PORT=3000
else
  NEXT=blue
  NEXT_PORT=3000
  CURRENT_PORT=3001
fi
log "current=$CURRENT (:$CURRENT_PORT) next=$NEXT (:$NEXT_PORT) sha=$GIT_SHA"

cd "$SERVER_DIR"
export GIT_SHA
# RELEASE carries the TrunkVer when the deploy workflow set it; pm2 --update-env
# forwards it to the app so resolveRelease() reports it. Unset on a manual run
# is fine — resolveRelease() falls back to GIT_SHA.
export RELEASE

# Bring up the next color; pm2 keeps the current color serving on its port.
NEXT_STARTED_AT="$SECONDS"
run pm2 start "$ECOSYSTEM" --only "server-$NEXT" --update-env

# The heap ceiling is declared in the ecosystem config, but declaring it is not
# the same as the process getting it: pm2 stored --max-old-space-size and then
# spawned a bare `node src/server.js` anyway, so prod ran at node's ~4144MB
# default until it OOM-crashed there on 2026-07-29. Config was green the whole
# time. Assert against the spawned process instead, so a silently-dropped flag
# fails the deploy rather than waiting for the next out-of-memory crash.
if [ "$DRY_RUN" != "1" ]; then
  NEXT_PID="$(pm2 pid "server-$NEXT" 2>/dev/null | tr -d '[:space:]')"
  verify_next_env "$NEXT_PID" || exit 1
fi

if ! wait_for_sha "http://127.0.0.1:$NEXT_PORT$HEALTH_PATH"; then
  log "server-$NEXT failed health check on :$NEXT_PORT — removing it; current color still live"
  run pm2 delete "server-$NEXT"
  exit 1
fi

# Smoke the new color on its own port while Apache still routes every user to
# the current one, so a failing build is never switched to.
if ! run_smoke "http://127.0.0.1:$NEXT_PORT"; then
  log "server-$NEXT failed the smoke check on :$NEXT_PORT — removing it; current color still live"
  run pm2 delete "server-$NEXT"
  exit 1
fi

# Swap both Apache upstreams (HTTP + WebSocket) to the new color, then one
# graceful reload applies them together.
swap_upstreams "$NEXT_PORT"
run sudo apachectl graceful

# Verify the swap took effect through Apache before retiring the old color.
if ! wait_for_sha "$PUBLIC_HEALTH_URL"; then
  log "post-swap check failed at $PUBLIC_HEALTH_URL — rolling back to :$CURRENT_PORT"
  swap_upstreams "$CURRENT_PORT"
  run sudo apachectl graceful
  run pm2 delete "server-$NEXT"
  exit 1
fi

# Recorded before the old color is retired: that can take minutes, and a run cut
# off in the middle must not leave the next deploy with the wrong live color.
if [ "$DRY_RUN" = "1" ]; then
  log "DRY_RUN: would record live color as $NEXT in $STATE_FILE"
  log "DRY_RUN: would record last-good sha in ${DEPLOY_LAST_GOOD_FILE:-$HOME/.deploy_last_good}"
else
  echo "$NEXT" > "$STATE_FILE"
  # The sha whose build is now live on disk AND in the running process. A
  # failed later deploy restores the checkout to this via
  # scripts/deploy-restore-last-good.sh, so the live color can always be
  # restarted safely (see issue #4016 / the 2026-08-06 outage).
  git -C "$SERVER_DIR" rev-parse HEAD > "${DEPLOY_LAST_GOOD_FILE:-$HOME/.deploy_last_good}"
fi
# A reboot starts what pm2 saved last. Until the new color is in that list, a
# run cut off below would bring back only the old color, on the port Apache no
# longer uses.
run pm2 save || log "could not save the pm2 process list"

# New color is live and verified, but `apachectl graceful` keeps the pre-reload
# worker children alive on the OLD config until they finish their current
# request — those children still proxy to :$CURRENT_PORT. Wait for them to turn
# over before killing the old color, or they hit a dead port and return 503
# (the AH00957 "Connection refused" seen in the Apache error log at swap time).
if [ "$DRY_RUN" = "1" ]; then
  log "DRY_RUN: skip ${OLD_COLOR_DRAIN_SECONDS}s old-config drain"
else
  log "letting Apache's old-config workers drain for ${OLD_COLOR_DRAIN_SECONDS}s before retiring :$CURRENT_PORT"
  sleep "$OLD_COLOR_DRAIN_SECONDS"
fi

if [ "$DRY_RUN" = "1" ]; then
  log "DRY_RUN: skip waiting for uploads on :$CURRENT_PORT"
else
  wait_for_uploads "http://127.0.0.1:$CURRENT_PORT$UPLOADS_PATH" \
    "$((NEXT_STARTED_AT + OLD_COLOR_RETIRE_BY_SECONDS))"
fi

# Drain the old color via SIGINT -> the graceful-shutdown handler (bounded by
# kill_timeout), then remove it. A missing old color (first-run bootstrap leaves
# it named "server") is not fatal here.
run pm2 stop "server-$CURRENT" || log "could not stop server-$CURRENT (already gone?)"
run pm2 delete "server-$CURRENT" || log "could not delete server-$CURRENT (already gone?)"
run pm2 save

log "deploy complete — live color is $NEXT on :$NEXT_PORT"
