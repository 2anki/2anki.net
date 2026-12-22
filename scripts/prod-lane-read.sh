#!/usr/bin/env bash
# Per-lane conversion durations, read on the prod box and fed over stdin:
#   git show origin/main:scripts/prod-lane-read.sh | ssh -o ConnectTimeout=10 alemayhu@2anki.net 'bash -s -- 24'
#   git show origin/main:scripts/prod-lane-read.sh | ssh -o ConnectTimeout=10 alemayhu@2anki.net 'bash -s -- 2026-11-24T09:30Z'
# The argument is a window in hours, or a UTC start (to the hour, minute or
# second) such as a deploy time, the same as stall-read.sh. It reads only the
# pm2 log files and prints counts and durations: lane, outcome and tool names
# from a fixed vocabulary, and numbers. No line is printed as it was logged, so
# nothing about a user, a file or a job leaves the box. Tests point it at
# fixture logs with PROD_CHECK_LOG_DIR (python3 scripts/prod-lane-read.test.py).
# Everything runs inside main with stdin from /dev/null, so no command can eat
# the rest of the script off the ssh stdin and a cut-off transfer runs nothing.

# The long-task watch thresholds (LONG_UPLOAD_TASK_THRESHOLD_MS and
# LONG_BACKGROUND_TASK_THRESHOLD_MS); the tests fail when they drift apart.
UPLOAD_LONG_MS=1800000
BACKGROUND_LONG_MS=14400000

in_window() {
  awk -v s="$1" '/^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]/ && substr($0,1,length(s)) >= s'
}

pool_tasks() {
  awk '{ line = $0; sub(/^[^ ]* /, "", line) }
       match(line, /^\[conversion-pool\] task lane=(upload|background) outcome=[a-z]+ run_ms=[0-9]+ /) {
         split(substr(line, RSTART, RLENGTH), f, /[ =]/)
         print f[4], f[6], f[8] }'
}

tool_runs() {
  awk '{ line = $0; sub(/^[^ ]* /, "", line) }
       match(line, /^\[tool\] name=[a-z_]+ (lane=(upload|background|none) )?outcome=[a-z]+ run_ms=[0-9]+ /) {
         n = split(substr(line, RSTART, RLENGTH), f, /[ =]/)
         if (n == 10) print f[5], f[3], f[7], f[9]
         else print "unknown", f[3], f[5], f[7] }'
}

# Input: one "<key...> <ms>" per line, sorted by key and then ms ascending.
# Nearest-rank percentiles, so each figure is a run that happened.
percentiles() {
  awk -v keys="$1" '
    function rank(p, n) { r = int((p * n + 99) / 100); return r < 1 ? 1 : r }
    function flush() {
      if (count == 0) return
      print prev, "n=" count, "p50=" v[rank(50, count)], "p90=" v[rank(90, count)], "p99=" v[rank(99, count)], "max=" v[count]
    }
    {
      key = $1
      for (i = 2; i <= keys; i++) key = key " " $i
      if (key != prev) { flush(); prev = key; count = 0 }
      v[++count] = $(keys + 1)
    }
    END { flush() }'
}

main() {
  set -uo pipefail
  export LC_ALL=C

  local arg since label log_dir until work
  arg="${1-24}"
  if [[ "$arg" =~ ^[0-9]+$ ]]; then
    since=$(date -u -d "-${arg} hours" +%FT%H 2>/dev/null || date -u -v-"${arg}"H +%FT%H)
    label="last ${arg}h"
  elif [[ "$arg" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}(:[0-9]{2}(:[0-9]{2})?)?Z?$ ]]; then
    since="${arg%Z}"
    since="${since:0:16}"
    label="from ${since} UTC"
  else
    echo "window must be whole hours or a UTC start like 2026-11-03T09:30, got: $arg" >&2
    return 2
  fi
  if [ -z "$since" ]; then
    echo "could not work out a window start from: $arg" >&2
    return 2
  fi
  log_dir="${PROD_CHECK_LOG_DIR:-$HOME/.pm2/logs}"
  until=$(date -u +%FT%H:%M)

  PROD_LANE_WORK=$(mktemp -d)
  trap 'rm -rf "$PROD_LANE_WORK"' EXIT
  work="$PROD_LANE_WORK"

  shopt -s nullglob
  local files=("$log_dir"/server-*-out*.log "$log_dir"/server-*-error*.log)
  shopt -u nullglob
  if [ "${#files[@]}" -gt 0 ]; then
    cat "${files[@]}" | in_window "$since" > "$work/window"
  else
    : > "$work/window"
  fi
  pool_tasks < "$work/window" > "$work/tasks"
  tool_runs < "$work/window" > "$work/tools"

  local lines samples task_lines tool_lines
  lines=$(wc -l < "$work/window" | tr -d ' ')
  samples=$(grep -ac '\[memory\]' "$work/window")
  task_lines=$(wc -l < "$work/tasks" | tr -d ' ')
  tool_lines=$(wc -l < "$work/tools" | tr -d ' ')
  echo "== window: ${label} (since ${since}, until ${until}), ${lines} lines, ${samples} memory samples, ${task_lines} pool task lines, ${tool_lines} tool lines"
  if [ "$lines" -eq 0 ]; then
    echo "no log lines in the window under $log_dir, so there is nothing to read" >&2
    return 3
  fi
  if [ "$samples" -eq 0 ]; then
    echo "no [memory] samples in the window, so the out logs were not read" >&2
    return 4
  fi

  echo "== pool tasks by lane and outcome (lane outcome count)"
  awk '{ print $1, $2 }' "$work/tasks" | sort | uniq -c | awk '{ print $2, $3, $1 }'

  echo "== pool run_ms by lane (n p50 p90 p99 max)"
  awk '{ print $1, $3 }' "$work/tasks" | sort -k1,1 -k2,2n | percentiles 1

  echo "== long-task alert lines by lane"
  awk '{ line = $0; sub(/^[^ ]* /, "", line) }
       match(line, /^\[conversion-pool\] long-task lane=(upload|background) /) {
         split(substr(line, RSTART, RLENGTH), f, /[ =]/)
         print f[4] }' "$work/window" | sort | uniq -c | awk '{ print $2, $1 }'

  echo "== pool tasks past the long-task threshold by lane (upload ${UPLOAD_LONG_MS} ms, background ${BACKGROUND_LONG_MS} ms)"
  awk -v up="$UPLOAD_LONG_MS" -v bg="$BACKGROUND_LONG_MS" '
    $1 == "upload" && $3 >= up { u++ }
    $1 == "background" && $3 >= bg { b++ }
    END { print "upload", u + 0; print "background", b + 0 }' "$work/tasks"

  echo "== tool runs by lane, tool and outcome (lane tool outcome count)"
  awk '{ print $1, $2, $3 }' "$work/tools" | sort | uniq -c | awk '{ print $2, $3, $4, $1 }'

  echo "== tool run_ms by lane and tool (n p50 p90 p99 max)"
  awk '{ print $1, $2, $4 }' "$work/tools" | sort -k1,1 -k2,2 -k3,3n | percentiles 2
}

main "$@" < /dev/null
