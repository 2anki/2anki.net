# Blue-green deploys

Zero-downtime cutover for 2anki.net: two pm2 apps on two ports, Apache routes to
whichever is live, the deploy script flips the route and gracefully reloads
Apache. No application code is involved. Full rationale (and why not pm2 cluster
mode) is in the original spec — recover it with
`git log -p -- Documentation/specs/blue-green-deploys.md`.

**Status: live.** `.github/workflows/deploy.2anki.net.yml` runs
`scripts/deploy-blue-green.sh` on every deploy (wired in by #2800); prod
alternates `server-blue` (:3000) and `server-green` (:3001). The
[Rollout](#rollout) and bootstrap sections below are kept as the runbook for the
manual cutovers that preceded the switch and for re-bootstrapping after an
incident.

## Pieces

| Piece | Where | Owner |
|---|---|---|
| `ecosystem.blue-green.config.js` | repo | two apps: `server-blue` (`PORT=3000`), `server-green` (`PORT=3001`) |
| `scripts/deploy-blue-green.sh` | repo | the cutover: start next color → health-check → smoke-check → swap Apache → drain old color |
| `scripts/prod-smoke.ts` | repo | the smoke check: pages, app bundle and a real sample conversion against one base URL (logic in `src/lib/deploySmoke/`) |
| `/etc/apache2/conf-2anki-upstream.conf` | prod, generated | HTTP `ProxyPass`/`ProxyPassReverse`, plus `timeout=900` `ProxyPass` lines for `/api/upload` and `/api/apkg`; rewritten by the script each deploy |
| `/etc/apache2/conf-2anki-ws-upstream.conf` | prod, generated | the Ankify WebSocket `RewriteRule` (`/v/*`); rewritten by the script each deploy |
| four Apache vhosts (`000-2anki*`, `000-beta*`) | prod, manual one-time edit | each `Include`s the upstream file(s) instead of static directives — see [One-time Apache setup](#one-time-apache-setup) |
| `~/.deploy_color` | prod, state | `blue` or `green` — the currently live color |

`server-green` binds 3001 even though prod's `.env` sets `PORT=3000`: pm2 injects
`PORT=3001` into the environment, and `dotenv.config()` runs with `override:
false`, so the pm2 value wins. Confirmed against prod.

## One-time Apache setup

Prod does **not** have a single proxy vhost. Four enabled vhosts all proxy the
same backend on `localhost:3000`:

| vhost | serves |
|---|---|
| `000-2anki.conf` | `2anki.net` :80 |
| `000-2anki-le-ssl.conf` | `2anki.net` :443 (the live site) |
| `000-beta.conf` | `beta.2anki.net` :80 |
| `000-beta-le-ssl.conf` | `beta.2anki.net` :443 |

Every one of them must track the live color, because a cutover deletes the old
color's port — any vhost (or rewrite) left hardcoded at `:3000` returns 502 the
moment the live color moves to green, beta included.

There are **two** kinds of upstream reference, so the script flips two include
files:

- **HTTP** — `ProxyPass`/`ProxyPassReverse`, present in all four vhosts.
- **WebSocket** — the Ankify `/v/*` `RewriteRule` (`ws://localhost:3000`),
  present only in the live `000-2anki-le-ssl.conf`.

In all four vhosts, replace the two proxy lines with the HTTP include:

```apache
# before (in every app-serving vhost)
ProxyPass / http://localhost:3000/
ProxyPassReverse / http://localhost:3000/

# after
Include /etc/apache2/conf-2anki-upstream.conf
```

In `000-2anki-le-ssl.conf` only, also replace the WebSocket rewrite block with
the WS include:

```apache
# before
RewriteEngine on
RewriteCond %{HTTP:Upgrade} =websocket [NC]
RewriteRule ^/v/(.*)$ ws://localhost:3000/v/$1 [P,L]

# after
Include /etc/apache2/conf-2anki-ws-upstream.conf
```

Seed both include files at the current live port (3000) so Apache has a valid
config before the first script run, then verify and reload:

```bash
printf 'ProxyPass /api/upload http://127.0.0.1:3000/api/upload timeout=900\nProxyPass /api/apkg http://127.0.0.1:3000/api/apkg timeout=900\nProxyPass / http://127.0.0.1:3000/\nProxyPassReverse / http://127.0.0.1:3000/\n' \
  | sudo tee /etc/apache2/conf-2anki-upstream.conf
printf 'RewriteEngine on\nRewriteCond %%{HTTP:Upgrade} =websocket [NC]\nRewriteRule ^/v/(.*)$ ws://127.0.0.1:3000/v/$1 [P,L]\n' \
  | sudo tee /etc/apache2/conf-2anki-ws-upstream.conf
sudo apachectl configtest && sudo apachectl graceful
```

`127.0.0.1` and `localhost` are equivalent here; the script writes `127.0.0.1`
to avoid IPv6-localhost resolution surprises. The deploy user already has
passwordless sudo (`NOPASSWD: ALL`), so `tee`, `mv`, and `apachectl` work
unattended.

While you're in `sites-enabled/`, move the stale
`000-2anki-le-ssl.conf.bak.*` backup out of the directory. Apache only loads
`*.conf`, so it's inert today, but a backup that ends in `.conf` would silently
load a second, conflicting vhost.

## First cutover (bootstrap)

The live app is currently a single pm2 process named `server` on 3000. The
script alternates `server-blue` / `server-green`, so the first cutover retires
`server` by hand. Run from `~/src/github.com/2anki/2anki.net` after a normal
build, with `GIT_SHA` exported to the deployed sha:

```bash
# 1. Start green on the free port (3000 is still taken by `server`).
pm2 start ecosystem.blue-green.config.js --only server-green --update-env

# 2. Confirm green reports the right sha.
curl -fsS http://127.0.0.1:3001/api/version | jq .sha   # expect $GIT_SHA

# 3. Point Apache at green and reload.
printf 'ProxyPass / http://127.0.0.1:3001/\nProxyPassReverse / http://127.0.0.1:3001/\n' \
  | sudo tee /etc/apache2/conf-2anki-upstream.conf
sudo apachectl graceful
curl -fsS https://2anki.net/api/version | jq .sha        # expect $GIT_SHA

# 4. Retire the old single-color app and record state.
pm2 stop server && pm2 delete server && pm2 save
echo green > ~/.deploy_color
```

From here, every deploy is just `GIT_SHA=<sha> scripts/deploy-blue-green.sh`,
which alternates colors automatically.

## Steady-state run

```bash
cd ~/src/github.com/2anki/2anki.net
export GIT_SHA=<the sha you just built>
scripts/deploy-blue-green.sh
```

What it does: reads `~/.deploy_color`, starts the other color, waits up to 30s
for its `/api/version` to report `GIT_SHA`, runs the [smoke check](#smoke-check)
against the new color's own port, rewrites both Apache includes (HTTP
and WebSocket) to the new port, `apachectl graceful` once, verifies
`https://2anki.net/api/version` reports the new sha, waits
`OLD_COLOR_DRAIN_SECONDS` (default 15) for Apache's pre-reload worker children to
turn over, [waits for the old color's uploads](#waiting-for-uploads), then drains
and deletes the old color (SIGINT → the graceful-shutdown handler, bounded by
`kill_timeout`). The new color goes to `~/.deploy_color`, and its sha to
`~/.deploy_last_good`, as soon as the public check passes, and `pm2 save` runs
then too, before those waits. A run cut off during them leaves the right state
for the next deploy and for a reboot.

The drain wait closes the only zero-downtime gap in the cutover: `apachectl
graceful` does not switch every Apache worker at once — pre-reload children keep
serving with the OLD config (still proxying to the old color's port) until they
finish their current request. Killing the old color the instant the public
health check passes left those children pointed at a dead port, so they returned
503 with `(111)Connection refused: AH00957` in the Apache error log. Pausing
before the kill lets them retire against a still-live backend.

If the new color fails its health check or its smoke check, the script deletes
it and exits non-zero — the current color never stopped serving, and the
workflow restores the last-good build on disk (`scripts/deploy-restore-last-good.sh`).
The restore does not roll back migrations: its log names the migration files
added since last-good, and boot (`setupDatabase`) runs `migrate.latest` without
list validation, with a `[migrations]` warning naming them, when every
migration the database records without a file sorts after the build's newest
migration file and every file in the build is already applied (#5163). Any
other drift, such as a renamed applied migration or an empty `migrations/`,
still fails the boot. The tolerance ends once main adds a migration, so if the
failed migration is reverted rather than re-landed, undo its schema change (run
its `down`) and delete its `knex_migrations` row by hand before the next deploy.
If the post-swap public check fails, it rewrites both includes back to the old
color's port, reloads, and exits.

## Waiting for uploads

An upload converts inside its request and may take up to 14 minutes, but a
stopping process gives its conversions about 83 seconds. A deploy used to stop
the old color right after the Apache drain, so an upload that needed longer was
cut off and answered 503.

The script now reads `/api/version/uploads-in-progress` on the old color's own
port every `UPLOAD_POLL_SECONDS` and stops the old color after two reads in a
row without an upload. Only a direct loopback request gets an answer; anything
that came through Apache gets a 404. A color that cannot answer counts as having
no uploads. The new color serves everyone else during the wait.

The wait ends `OLD_COLOR_RETIRE_BY_SECONDS` after the new color started, whatever
is still running. Do not raise it on its own: the new color marks jobs orphaned
before its boot as interrupted after ten minutes, and the old color must be gone
by then (`scheduleInterruptedJobSweep.test.ts` holds the two together). Not
covered: an upload that needs longer than that; a file still being sent, which is
not counted until it starts converting; photo conversions and locked-PDF retries,
which run in the main process and not in the counted pool; and Notion
conversions, which the new color resumes. The workflow's `command_timeout` has to
cover the build plus this wait.

## Smoke check

`/api/version` reporting the right sha proves the process booted, not that it
serves what users get. #4730 (2026-10-15) served the home shell, with the home
`<title>` and canonical, on every prerendered landing page for six days behind
a green health check, until #4901 fixed it. The smoke check runs before the
swap, against `http://127.0.0.1:<next port>`, so a failing build is never
switched to. It checks:

- `/`, `/upload/`, `/pricing/` and a handful of prerendered landing pages
  (`/pdf-to-anki/`, `/notion-to-anki/`, `/convert/`, two `/convert/*`, one
  `/answers/*`) return 200, the app shell (`<div id="root">` + module script)
  and their own canonical; every page but `/` must have a title different from
  the home page's. The list is `DEPLOY_SMOKE_PAGES` in
  `src/lib/deploySmoke/runDeploySmoke.ts`.
- The app bundle the home page loads (on the asset CDN) returns 200.
- `POST /api/upload/sample` returns an `.apkg` with the sample deck's card
  count — the parser and the `create_deck` Python bridge, end to end.

What it writes on prod: one `request_logs` row per request to the new color (the same
observability rows the `/api/version` health check writes). The sample
conversion writes no upload, job or held-deck row and counts against no card
allowance; its one analytics event, `sample_conversion_succeeded`, is skipped
for smoke traffic. Smoke traffic is a request carrying `x-2anki-deploy-smoke: 1`
on a direct loopback connection with no `X-Forwarded-For` — Apache adds that
header to everything it proxies, so outside traffic cannot match. It skips the
event only; every limit still applies. The app log line
`[deploy-smoke] sample conversion served N cards` marks each skipped event.

Run it by hand against any base URL (read-only except the sample conversion,
which records a normal `sample_conversion_succeeded` event when it is not on
loopback):

```bash
node_modules/.bin/tsx scripts/prod-smoke.ts http://127.0.0.1:3001
```

A hand run against a color that is already serving gets the sample deck that
process cached on its first conversion, so it does not re-exercise the parser or
`create_deck`; the deploy run does, because the new color is fresh.

Passing probes print `[smoke] ok <label>`, then each failure prints
`[smoke] FAIL <reason>` (a probe can fail more than one way), all on stdout, then one `[smoke] passed|FAILED against <url>` summary line; read it in the
deploy run log (`gh run view <id> --log | grep '\[smoke\]'`), not pm2. A run
with no summary line (a crash or a usage error prints `[smoke] FAILED: …`)
failed. A non-200 sample conversion quotes the first 200 bytes of the response;
the failed color's own log is `~/.pm2/logs/server-<color>-error.log` (the
workflow's `pm2 logs` dump shows the live color). The bundle probe depends on
the asset CDN, so a Spaces outage fails deploys too — users would get a blank
page from that build anyway.

## Dry-run

`DRY_RUN=1` prints every privileged or destructive action instead of running it,
and skips the health-check waits and the smoke check. Safe to run anywhere:

```bash
DRY_RUN=1 GIT_SHA=test scripts/deploy-blue-green.sh
```

For a real cutover against a non-prod box, override the paths:

```bash
SERVER_DIR=/path/to/checkout \
DEPLOY_COLOR_FILE=/tmp/deploy_color \
UPSTREAM_CONF=/tmp/upstream.conf \
WS_UPSTREAM_CONF=/tmp/ws-upstream.conf \
PUBLIC_HEALTH_URL=http://localhost/api/version \
GIT_SHA=<sha> scripts/deploy-blue-green.sh
```

## Config

| Env var | Default | Purpose |
|---|---|---|
| `GIT_SHA` | *(required)* | sha the health checks must match |
| `SERVER_DIR` | `~/src/github.com/2anki/2anki.net` | repo checkout on the box |
| `DEPLOY_COLOR_FILE` | `~/.deploy_color` | live-color state file |
| `UPSTREAM_CONF` | `/etc/apache2/conf-2anki-upstream.conf` | generated HTTP proxy include |
| `WS_UPSTREAM_CONF` | `/etc/apache2/conf-2anki-ws-upstream.conf` | generated WebSocket (`/v/*`) include |
| `ECOSYSTEM` | `$SERVER_DIR/ecosystem.blue-green.config.js` | pm2 app definitions |
| `PUBLIC_HEALTH_URL` | `https://2anki.net/api/version` | post-swap verification URL |
| `OLD_COLOR_DRAIN_SECONDS` | `15` | pause after the verified swap so Apache's pre-reload workers drain off the old color before it's killed |
| `OLD_COLOR_RETIRE_BY_SECONDS` | `430` | seconds after the new color started when the old one is stopped even if uploads are still running |
| `UPLOAD_POLL_SECONDS` | `5` | pause between two reads of the old color's running uploads |
| `DEPLOY_LOCK_FILE` | `~/.2anki-deploy.lock` | flock target |
| `DRY_RUN` | `0` | `1` prints actions instead of running them |

### Locking against certbot

The script `flock`s `DEPLOY_LOCK_FILE` so two deploys can't overlap. The
`mv`-from-same-directory swap is already atomic, so a certbot Apache reload can't
read a half-written include. To fully serialize a deploy against the cert-renewal
reload, point both at one root-writable lock path — set `DEPLOY_LOCK_FILE` here
and wrap the certbot deploy hook in `flock <same path> -- apachectl graceful`.
On a box without `flock` (some minimal containers) the script logs and continues
without the lock; prod has util-linux.

## Rollout

Per the spec's test plan:

1. Review this doc and the script.
2. Dry-run (`DRY_RUN=1`, or a local docker box running pm2 + Apache) with a
   parallel `curl` loop measuring the 200/502 ratio across the swap.
3. Run the bootstrap, then 2–3 manual prod cutovers during low-traffic hours,
   watching the curl loop from outside the box. Expect 100% 200s through the swap.
4. After 3 clean prod swaps, a follow-up PR replaces the single-color step in
   `deploy.2anki.net.yml` with this script.
