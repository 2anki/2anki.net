---
name: verify-2anki
description: Launch the 2anki.net stack locally (Express API on :2020, Vite web on :3000), drive a feature the way a user does with Playwright, and keep screenshots, console, network and the resulting deck as proof. Covers upload and convert, Notion conversion, the MCP connector, photo to deck, the limit wall and pricing, held decks, My decks, sign-in, Ankify, mind maps, print, apkg to CSV and image occlusion. Use it to prove a web or API change works before a PR, for a browser check, or when you need to know which visitors reach a surface (features/README.md).
---

# verify-2anki

Drive the real app, not mocks: real server, real database, real `create_deck` Python. The feature map in `features/` says what exists, how a user reaches it, who can reach it and how to drive it. Start there: `features/README.md`.

All helpers live in `.claude/skills/verify-2anki/scripts/` and are run from the repository root (a worktree works).

## Launch

```bash
bash .claude/skills/verify-2anki/scripts/verify.sh launch
```

What it does:

- Linux only: it needs `ss`, `setsid` and `/proc`, and fails fast when one is missing rather than skipping the port guard.
- **Threat model.** The database checks catch an accidental production or remote configuration: a copied production `.env`, a stray `DATABASE_URL` or `PGHOST`, a `NODE_ENV=production`. They do not stop someone who deliberately crafts an env file, shell or pnpm config to defeat them; anyone who controls those can already run code as you.
- Before anything else, `scripts/env_guard.mjs` checks the configuration. It runs through `pnpm exec tsx --env-file=<env>`, the launcher and env file the server gets, so pnpm's `node-options` reach it too. It refuses a `NODE_OPTIONS` (or `npm_config_node_options`) that loads code (`-r`, `--require`, `--import`, `--loader`, `--experimental-loader`, `--env-file`), from the shell, the env file, pnpm or the checkout `.env`, since that code would run in the server and not in the guard. It imports the server's knex from `src/data_layer` before loading the checkout's `.env`, because the server's imports run before its `dotenv.config` call; then it loads the checkout's `.env` with dotenv and passes those knex settings, and the `DATABASE_URL` left after dotenv (which the conversion child processes inherit), through `pg`'s own `ConnectionParameters`. Each resulting host, any `hostaddr`, and every `PGHOST`/`PGHOSTADDR` entry must be localhost, 127.0.0.1, ::1 or a unix socket path; a set `PGSERVICE` is refused. It also refuses a `DATABASE_URL` that is not `postgres://`/`postgresql://` or holds a line break or NUL, `NODE_ENV=production`, `INSTANCE_ID=singapore` (that instance skips the background jobs, so the ready line never prints), and a live Stripe or SendGrid key anywhere in the environment. `verify.sh check-env ENV_FILE [CHECKOUT_ENV]` runs it alone. It mirrors the server's load order by hand: the tests pin the launcher and the single `dotenv.config` call, not every reader of `DATABASE_URL`.
- Inside the server, `scripts/db_tripwire.mjs` is preloaded with `--import`. The conversion child processes are forked with their own `execArgv` (`src/lib/conversionProcessPool.ts`), so they do not load it; only the static guard covers the `DATABASE_URL` they inherit. It wraps `pg`'s `Client.connect`: a non-local host ends the process with exit 70 before it connects, and once connected it asks the database for `inet_server_addr()` before knex gets the connection, ending the process if the answer is not loopback (a unix socket answers with no address). It does this before any migration runs, and it catches a misconfiguration the static guard missed. Each connection is a line in `<run>/evidence/db-connections.jsonl`, and doctor fails unless that log has connections and all of them were local. The preload lives only in this skill; production never loads it. If the address check itself fails, it closes that connection and passes the error on. It cannot see a port-forwarded localhost or a forwarded socket, and code that unpatches `pg` defeats it. It also stops launch, failing safe, for a Postgres that answers from a non-loopback address (a Docker-published one answers from the container IP) and for a bracketed `postgres://u@[::1]/n`, whose host knex's connection parser keeps with its brackets: point the env at `localhost` or a socket instead.
- Refuses if :2020 or :3000 is already listening. The Vite proxy target is fixed to `localhost:2020` (`web/vite.config.ts`), so only one stack runs per machine; never drive someone else's instance.
- Env file: `$VERIFY_ENV_FILE`, else `./.env`, else the main checkout's `.env` (development values only). Python: `$PYTHON`, else `./create_deck/venv/bin/python3`, else the main checkout's venv (a worktree has none).
- Resolves the venv Python next: a set `$PYTHON` that is not executable stops launch here instead of falling back to the venv.
- Starts the server as `LOCAL_DEV=true pnpm exec tsx --import <db_tripwire.mjs> --env-file=<env> src/server.ts` and the web as `BROWSER=none pnpm exec vite --port 3000 --strictPort` in `web/`, each in its own process group (`setsid`), and records each group id with its leader's start time, so a later cleanup never signals a reused id or anything at or below 1.
- Ready means usable: the server log reaches `Ankify polling worker scheduled`, which prints only after `migrate.latest` and the background jobs (`src/server.ts`, `src/app/bootstrapBackgroundJobs.ts`); `/api/health` answers long before that. Then the web serves `<div id="root">`. Boot took about 60 s on a loaded machine.
- Ends by running doctor.

Run directory: `~/.cache/verify-2anki/runs/<UTC stamp>/` (override the root with `VERIFY_2ANKI_HOME`), with `~/.cache/verify-2anki/current` pointing at the latest. `state/` holds pid files, `evidence/` holds everything else.

Teardown is `cleanup` below.

## Doctor

```bash
bash .claude/skills/verify-2anki/scripts/verify.sh doctor
```

Read-only. Run it first whenever anything looks off. It checks that both process groups are alive, that :2020 and :3000 are owned by this run's groups, that the server's working directory is this checkout (right build), that boot finished, `GET /api/health` is `ok`, `GET /api/health/db` is 200, the Vite proxy reaches the same server, the signed-out `GET /api/users/debug/locals` answers with `features` and no user id, the SPA shell is served, the venv Python imports `anki`, and every database connection the tripwire logged was local. It prints `doctor: instance is worth driving` or fails naming the check.

## Drive

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs upload [file] [--route /upload]
node .claude/skills/verify-2anki/scripts/drive.mjs smoke <route>
```

`VERIFY_BASE_URL` (default `http://localhost:3000`) is accepted only as http on localhost, 127.0.0.1 or [::1], and a route must resolve to that same origin (`scripts/guards.mjs`), so `//host`, `/\host` and `/<tab>/host` are refused. Each recipe runs at 375x812 and 1280x800, each in a fresh signed-out browser context, using the Playwright that `web/` already installs.

- `upload` is the proven journey: open the route, dismiss the cookie banner ("Only necessary"), set `input#pakker[type="file"]` (auto-submits), click "Convert anyway" when the Markdown gate shows, wait for `POST /api/upload/file`, catch the browser download, wait for the "Download deck" button, then open the `.apkg` with `inspect-apkg.py`. Default file: `fixtures/capitals.md` (nested bullets, 3 notes, deck "Capitals"; the recipe then checks for exactly 3 notes, `--expect-notes N` for your own file).
- `smoke` loads any route and screenshots it; use it for the signed-out view of every mapped feature (`/pricing/?ref=mcp`, `/limit?kind=anonymous&cards=40`, `/notion`).
- For anything else, write the steps from the feature file's "Driving it" section. Prefer roles with exact names (`getByRole('button', { name: 'Convert anyway', exact: true })`), ids and `data-testid`s. A non-exact role name also matches the file input, whose label wraps the whole dropzone.
- MCP is driven with curl; see `features/mcp-connector.md`.

## Evidence

Each recipe width writes `<run>/evidence/<recipe>-<width>/`:

| File | What it proves |
| --- | --- |
| `before.png`, `gate.png`, `after.png` or `page.png` | the action and the resulting screen, full page |
| `console.json` | every console line and page error; any error that is not third-party noise fails the run |
| `network.json` | every `/api/` call: method, path, status, content type, content disposition, `X-Card-Count`, and the first 500 characters of any 4xx/5xx body |
| the deck (`*.apkg`) and `deck.json` | the side effect: the file the user got and the notes inside it |
| `result.json` | each check, pass or fail, with detail |
| `failure.png` | the screen when a step threw |

`<run>/evidence/server.log`, `web.log`, `db-connections.jsonl` (one line per event with the process `pid`: `connected` with host, the address the database answered from and port, or `refused` with host and the reason) and `run.txt` (checkout, HEAD, env file, Python) sit next to them. Proof standards: drive the user path, never internal setters or test-only endpoints; show the action and the end state; check the side effect (the deck and its notes) beside what is visible; mock nothing (this skill runs no mocks, `web/tests/*.spec.ts` are the mocked suite).

## Cleanup

```bash
bash .claude/skills/verify-2anki/scripts/verify.sh cleanup
```

Kills only the two process groups `launch` recorded, and only while their leader's start time still matches (TERM, then KILL after 10 s), never by process name, removes `state/`, and lists the evidence that stays. Run it after every failed attempt too. If a port is still busy afterwards it says so and leaves the other owner alone. The repository's `scripts/reap-orphans.sh` (at the repo root, not in this skill) is for orphans from other sessions, not for this run. It treats a launched stack as an orphan (`setsid` reparents it to init), so `scripts/reap-orphans.sh --force`, which CLAUDE.md recommends after multi-agent sessions, kills a live verify run: run `verify.sh cleanup` first, or look at the dry run before forcing.

## Helpers

| Script | Use |
| --- | --- |
| `scripts/verify.sh launch\|doctor\|cleanup\|run-dir\|check-env` | stack lifecycle, read-only health check, env guard |
| `scripts/db_tripwire.mjs`, `scripts/db_check.mjs` | the in-server database tripwire and the decisions it and the env guard share |
| `scripts/env_guard.mjs`, `scripts/guards.mjs` | the env and URL guards; `src/routes/verify2ankiGuards.test.ts` has a case for every bypass found in review rounds 2 to 5 (each failed against the guard it replaced), the PG* and NODE_OPTIONS variables, the tripwire's refusals, the launch call site and the drive.mjs wiring; it does not prove the guard matches a future change to the server's load order |
| `scripts/drive.mjs upload\|smoke` | Playwright recipes with evidence capture |
| `scripts/inspect-apkg.py <deck.apkg>` | `python3 -I`, standard library only: collection file, deck names, note count, first notes as JSON |

## Gotchas

- Launch applies the checkout's migrations to the shared local database `n` (`setupDatabase` runs `migrate.latest` on boot). A branch with a new migration changes the database every other checkout uses.
- The server starts the background jobs on boot, the Ankify polling worker included, against that same database.
- Through :3000 Vite serves every page and only `/api` is proxied, so server-side page routes do not run: `DefaultRouter`'s `/notion` login redirect, the `/pricing` connector arrival count, prerendered HTML and the `data-auth` hint from `sendIndex`. Those need a built web served by the server, which this skill does not do (UNVERIFIED).
- The local `.env` holds placeholders for Stripe and `SPACES_*` storage and no Notion, SendGrid or OAuth credentials. It holds a developer Anthropic key, and the guard does not refuse one (from the file or exported in the shell), so a driven Claude path spends real credits. Checkout, stored decks, holds, previews, emails and Notion paths cannot be proven locally, and Claude paths were not driven; each feature file marks them UNVERIFIED.
- No seeded user: every signed-in journey is UNVERIFIED until a run signs in. Do not create accounts or touch auth code to get one.
- `POST /api/upload/file` needs an allowed `Origin`; drive uploads from the browser, not curl.
- `drive.mjs` needs Playwright's Chromium under `~/.cache/ms-playwright`; if it is missing, run `pnpm --filter 2anki-web exec playwright install chromium` once.
- Other sessions' `vite preview` (ports 4173, 4174) also proxy `/api` to :2020, so your server log can hold their traffic. Filter `server.log` by the `localhost:3000` referer.
- `src/test/fixtures/simple-deck.md` (answers as indented paragraphs) converted to 0 cards through the browser on 2026-12-11 (400, empty deck; evidence kept as `simple-deck-zero-cards-*`), although `DeckParser.test.ts` parses it with `markdown-nested-bullet-points` on and the server default is on. Why the browser path differs is not traced.

Proven on 2026-12-11 in a worktree: launch, doctor, `upload` (3-note deck downloaded and read back at 375 and 1280) and `smoke /notion` (login redirect) at both widths, cleanup with both ports free, and the evidence still present afterwards. The worktree used the main checkout's `.env` and `create_deck/venv`; a checkout that has its own skips those two fallbacks, which were the only stand-in steps.
