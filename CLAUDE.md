# CLAUDE.md

Express/TypeScript server that converts Notion pages and uploaded files (HTML, markdown, xlsx, zip) into Anki `.apkg` decks. Frontend is the sibling workspace under `web/`.

**Standing authorization, do not ask.** When asked to work, name the branch `<type>/<short-slug>`, commit, push it, and open a ready PR with `gh pr create` (not `--draft`), then run **`/ship <n>`** (review agent, gate, merge, deploy watch, prod verify). This overrides the Bash tool's default "commit or push only when the user asks." Reserve `--draft` for work that genuinely isn't reviewable yet: a `/spec-draft-pr` spec awaiting `/implement`, or a draft reason from `/ship` step 1 or step 4 (a value only Alexander holds, new spend awaiting his approval, a rail-path assumption, a run failure the branch cannot fix).

## Repos — route work to the right one

Native iOS app, App Store/ASO, store metadata, StoreKit and Swift work belongs in `Laer-Smart/2anki.app`, not this checkout, and `csv-to-apkg` is a legacy sibling the server no longer uses. Read `.claude/docs/repos.md` before any such task or before filing an issue whose work lands in another repo.

Before changing a route or response the iOS/Mac app calls, read how the app uses it (`.claude/docs/repos.md`, which also covers a failed clone; that is not a stop); never ship on an assumption about it.

## Goal

Be the go-to place on the web to create beautiful Anki flashcards, fast and easy. Drop something in, get a clean deck back.
That is the whole goal — no user-count target, no revenue target, no weekly allocation quota (all retired 2026-09-11).
Every PR is checked against it: does this make creating flashcards on 2anki.net simpler, faster, or more beautiful? If it does none of the three, the PR body says why it still earns its place.

## Memory & sensitive data

- **File-based memory is on.** Use the harness memory under `~/.claude/projects/.../memory/` for Alexander's personal working preferences (for example, what he wants first when he asks for a server check) and non-sensitive context that does not belong in git. Feedback that should change how every agent works is a rule: it goes in `CLAUDE.md`, `.claude/rules/*` or the relevant `FEATURE.md`, where it is versioned and every agent sees it; memory is per-machine and nobody reviews it. The sensitive-data rule below covers memory files too.
- **Never store sensitive or live data.** Business metrics (MRR, ARPU, churn, sub counts), pricing, Stripe/prod settings, individual subscriber or reporter identifiers — retrieve these from production when needed (prod psql, Stripe dashboard/MCP, `/api/ops/*`, `/deploy-status`), never commit them to the repo or a local file. They go stale and they leak. This covers memory files, and secrets, keys and tokens never go in memory either.

## Design Context
- **Register**: product
- **Surface(s)**: `/ankify` (sync control panel) — first adopter of the locked DNA; widen as other surfaces follow
- **Purpose**: let paid power users see at a glance that their Notion→Anki sync is healthy and manage where decks land
- **Audience**: lifetime / Auto-Sync subscribers — serious med/law learners running a live 5-min sync
- **Personality**: precise, trustworthy, technical
- **DNA**: Swiss Panel — Swiss/International layout + a monospaced tabular data voice; signature move = the right-hand mono data column. See DESIGN.md.
- **Color**: reuse `web/src/styles/base.css` tokens (5 themes), one blue accent + the status triad — no new ramp
- **Constraints**: React, WCAG AA, the 5-theme token system, product restraint (one signature move exempt)

## Entry points

- Each layer under `src/` (routes → controllers → usecases → services → data_layer) has its own CLAUDE.md — read it before editing.
- Feature map and verify skill: `.claude/skills/verify-2anki/`. `features/` lists each feature's web routes, API routes and entry files; the skill drives the local stack to prove a change.
- Hot path docs — read the matching one before touching that surface: `src/lib/parser/FEATURE.md`, `src/services/NotionService/FEATURE.md`, `src/services/observability/FEATURE.md`, `src/lib/ankify/FEATURE.md`, `src/lib/claude/FEATURE.md`
- Copy and voice guide: `VOICE.md` — read before writing or changing any user-facing string
- MCP server setup: `.claude/MCP_README.md`
- Deeper context: `Documentation/`, `ROADMAP.md`.

## Run it

- Install: `pnpm install` (never `npm`/`yarn`).
- **Fresh worktree? Run `scripts/worktree-setup.sh` (or `pnpm install && pnpm --filter 2anki-web install`) as the FIRST action — before any test/lint/format/commit.** A `git worktree add` / `EnterWorktree` checkout has NO `node_modules` and NO Oxc native binaries; `pnpm test`/`oxfmt`/`oxlint` all fail with `vitest: command not found` or `Cannot find native binding` until you install. See the worktree-readiness gotcha below; don't burn a dozen calls rediscovering this mid-task.
- Dev: `pnpm dev` (server + web); server only: `pnpm dev:server`. Start it when you need it, kill it when you are done — a leaked dev server is what `scripts/reap-orphans.sh` exists for.
- TypeScript scripts: `npx tsx <script>` — never `ts-node`.
- Tests: `pnpm test <path>` to scope to one file. Filter by test name with `pnpm test <path> -t "name"`. **Do not add `--`**: `pnpm test -- <path> -t "name"` reaches vitest as `vitest run -- <path>`, which drops the path and runs the WHOLE suite. If output is truncated, rerun without coverage.
- All-green gate: `/check` (parallel server tsc + `arch` + web typecheck + web vitest + web lint). It runs the whole web suite, so before an ordinary push run the smaller local set in `.claude/agents/engineer.md` step 9 and leave the full suites to CI, which runs both on every push that changes code, except the packaged-deck tests (step 9 says when to run those locally). Two exceptions run locally: a dependency bump runs both (`.claude/commands/batch-tasks/dependabot.md` step 4), and `/ship` step 1b runs the full server suite on an auth rail change.
- **The web vitest suite takes about 146s, past the Bash tool's 120s default**: raise the timeout or run it in the background. Server vitest is about 60s, server `tsc` 11s, the rest under 3s.
- Migrations: create with `npx knex migrate:make <name> --knexfile ./src/KnexConfig.ts --migrations-directory ../migrations -x js`.
- **kanel runs IN the migration PR, never after — this is a hard gate.** A migration PR is not ready until kanel (`pnpm dlx kanel -c ./.kanelrc.js`) has regenerated `src/data_layer/public/` against the applied migration and those regenerated files are committed **in the same PR**. Hand-writing a generated type and deferring the kanel run to "later" is not an acceptable shipping state — the hand-written type drifts from the real schema and the deferral lands on Alexander. If a change adds/alters a table or column, the PR diff MUST include the matching `src/data_layer/public/*` regeneration.
  - **Recipe** (apply the migration first — kanel reads the live schema; env overrides for the stale `.env` `POSTGRES_USER`; git-add only the files your migration changed): see the kanel bullet in `.claude/docs/local-dev.md`.
  - **In a worktree that can't run kanel** (no local Postgres, no `POSTGRES_*`): do NOT hand-write and defer. Run `pnpm dlx kanel -c ./.kanelrc.js` from the **main checkout** (which has node_modules + the local DB) against the applied migration, then copy the regenerated `public/*` into the worktree branch before flipping the PR ready. Never edit `src/data_layer/public/` by hand.
- Production deploys via the `deploy.2anki.net.yml` workflow; after every deploy to 2anki.net, run `/deploy-status` to confirm the box is healthy.
- Read-only prod reads (windowed errors, post-deploy counts, SQL as the read-only database role, PR check wait) use `scripts/prod-errors.sh`, `prod-deploy-check.sh`, `prod-sql.sh` and `wait-pr.py`, never a rebuilt temp script: "Read-only checks" in `.claude/docs/prod-ops.md`. Their results never go into the repo, a PR or memory.

## Rules (loaded from .claude/rules/)

Always loaded — hot on most sessions:

@.claude/rules/security.md
@.claude/rules/testing.md
@.claude/rules/code-quality.md
@.claude/rules/support-confidentiality.md

`.claude/rules/dependencies.md` loads by itself when you read `package.json` or the lockfile; read it before adding, bumping or removing any dependency.

Load on demand — read these when the task touches the named surface (kept out of standing context to save tokens):

- `.claude/docs/autonomous-shipping.md` — read before merging anything or touching `.claude/hooks/hard_rails.py`: the merge gate, the hard-rail classifier, `/ship`, decisions and manual steps.
- `.claude/docs/browser-attestation.md` — read before merging any PR that touches `web/src/` (the merge hook enforces the attestation; this file explains both accepted forms), or when no browser is available to verify one.
- `.claude/docs/first-time-fix.md` — read before touching any user-reported bug, before writing a line of diagnosis.
- `.claude/docs/changelog.md` — read before adding a changelog entry or opening any `feat:`/`fix:` PR. The non-negotiable core: user-visible changes ship a changelog JSON in the same PR (merge hook enforces).
- `.claude/docs/support-email.md` — read before triaging a support `.eml` (read every image attachment first) or drafting or sending any support reply or user-facing email (draft goes to a `.txt` in Downloads, salutation/pronoun rules, no dashes, sending goes through `himalaya` from `support@2anki.net`, never the Gmail MCP).
- `.claude/docs/email-templates.md` — read before editing any template under `src/services/EmailService/templates/`.
- `.claude/docs/parallel-pr-coordination.md` — read before kicking off a multi-PR batch (more than two PRs in flight) or running `/spec-draft-pr` more than once in a row.
- `.claude/docs/local-dev.md` — read when running toolchain/migrations/checks locally on the maintainer's machine, working out of a git worktree, or diagnosing a pre-push/deploy-status oddity.
- `.claude/docs/i18n.md` — read before adding or changing any user-facing string, adding a language, or fanning out translation work. The web app ships in 11 locales via a glob namespace loader; a string added in one locale but not the other 10 renders stale/wrong.
- `.claude/docs/prod-ops.md` — read before changing a prod safety limit (heap, timeout, retry cap, pool size), swapping a model on a paid inference path, or diagnosing a failed deploy.
- `.claude/docs/spec-lifecycle.md` — read before `/spec-draft-pr` or `/implement`.
- `.claude/docs/follow-ups-project.md` — read before recording an adoption review, a T+30 read, any dated metric check or a step only Alexander can do.
- `.claude/docs/shell-hooks.md` — read before writing any Bash command that uses gh, or when a hook refuses a command.
- `.claude/docs/claude-md-details.md` — the incidents and reasons behind the short rules in this file; read when a rule here seems wrong or you want to change it.
- `.claude/docs/agents.md` — read before any `Agent` call, before writing an agent brief, or before `/trio`: when to spawn, which model, how to brief, the trio and its supporting cast.
- `.claude/docs/repos.md` — read before native app, App Store/ASO, StoreKit or Swift work, or `csv-to-apkg`.

## Git

- Conventional commit prefixes: `feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`, `perf:`, `ci:`, `build:`, `style:`, `revert:`. Keep the **subject ≤ 72 characters** — a commit-message hook rejects longer subjects; push the detail into the body, which must carry a real **why** (≥40 chars of non-trailer text).
- **Commit-message mechanics — avoid the hook fighting you.** Use `git commit -m "<type>: subject" -m "<why body>"` (the hook reads *every* `-m`: subject = first, body = the rest), or `git commit -F <file>` where the file was written in a **separate** Bash call. **Never put a `cat <<EOF` heredoc in the same Bash call as `git commit`**: two calls, (1) write files, (2) `git add <paths> && git commit …` (why: `.claude/docs/shell-hooks.md`).
- Always rebase on `origin/main` before opening a PR.
- One PR per feature. Never stack PRs — the deploy pipeline pulls a single branch.
- Push pattern: `git push -u origin <branch>` — never bare `git push`, never to `main`. The `safety.py` hook blocks both.
- **Open PRs with `gh pr create --repo 2anki/server --base main --head <branch>`.** Bare `gh pr create` resolves the base to the upstream fork parent and fails with `No commits between Laer-Smart:main and 2anki:<branch>`; the explicit `--repo`/`--base`/`--head` form is the reliable one. (The PR URL prints as `2anki/2anki.net` and pushes warn "This repository moved" — that's the canonical remote; same repo.) Same `--repo 2anki/server` for `gh pr view`/`merge`/`list`. **Exception: `gh issue list` with `--label` or `--search` goes through GitHub's search API, which does NOT follow the rename and silently returns 0 results under `2anki/server` — use `--repo 2anki/2anki.net` for those two flags** (2026-08-27: `/ship`'s digest lookup missed the day's issue and created a duplicate, #4264).
- **Autonomous shipping. Assume nobody reviews the code.** Agents build, merge and deploy their own PRs on Alexander's command, hard-rail PRs included (auth, payments/Stripe, subscriptions, checkout, webhooks, migrations, deploy pipeline, hooks/settings, prod safety limits — classifier in `.claude/hooks/hard_rails.py`). No human reads the diff before or after, so the agent owns stability and safety: tests that prove the behavior, `/ship`'s rail verification before merge (migration-reviewer, migrate/rollback, `/security-review`, Stripe MCP reads), and a post-deploy read of logs, webhooks and prod state, with a revert on any regression. `/ship` is the only agent path to `gh pr merge`; `check-merge-status.py` denies anything else (missing review marker, red rollup). Never `CLAUDE_SKIP_SAFETY` from an agent. Details: `.claude/docs/autonomous-shipping.md`.
- **SonarCloud is not a merge gate** (removed 2026-10-01). Its PR comments are worth reading; do not add a Sonar step back without the measurement that justifies it.
- The merge gate (`check-merge-status.py`): every `statusCheckRollup` entry COMPLETED and non-FAILURE, every `test*` check actually RAN (a stale SKIPPED test check is how the markdown-it 15 bump took prod down on 2026-08-06), dependency changes need a SUCCESS test run, and a `ship-review` marker for the head SHA. A hard-rail path adds `/ship`'s rail verification; it does not block. `/ship` satisfies all of it in order; don't hand-roll the sequence.
- **`gh pr ready` gets the same green gate as merge**: flip only when every `statusCheckRollup` entry is COMPLETED and non-FAILURE.
- Implementing a GitHub issue? First check for its card in `In Progress` and for open PRs on it, since sessions run on two machines; one card per piece of work (`.claude/docs/follow-ups-project.md`). Put `Closes #NNNN` in the PR body so the merge auto-closes it — #3908 needed a manual `gh issue close` because the link was missing.
- **Label started work `in-progress`**: add it to the PR and to its issue when the PR opens (`gh pr edit <n> --repo 2anki/server --add-label in-progress`, the same with `gh issue edit`). A PR that ships part of an issue says `Refs #NNNN`, not `Closes`, and the issue keeps the label. Remove it when a PR closes unmerged and nobody else is on the issue.
- Run the browser-attestation `gh pr edit --body-file` (ticking the boxes) and the `gh pr merge` as **two separate Bash calls**: the merge hooks accept only `gh pr merge <n> --repo 2anki/server --squash`, alone in the call. Every other Bash refusal, with the accepted form, is in `.claude/docs/shell-hooks.md`; in short, write values literally, pass PR bodies with `--body-file` and commit messages with `git commit -F <file>`.
- First push of a new branch: if the `pre-push` hook blocks with a WIP/false-positive warning on an otherwise-clean branch, re-run with `git push -u origin <branch> --no-verify` (the hook false-positives on a new branch's first push; only bypass when the branch is genuinely clean).
- Touching auth, payments, or external-API integration? Run `/security-review` before merge.
- After a merge outside `/ship`, clean up the local branch and worktrees: recipe in `.claude/docs/local-dev.md` ("Working from a git worktree").
- **When Alexander asks to check out a PR, run `gh pr checkout <n>` yourself.** If the branch is held by an `agent-*` worktree, `git worktree unlock <path> && git worktree remove <path>` and retry.
- GitHub issues for work follow-ups that need cross-cutting visibility, labels, or contributor pickup. Commit bodies for inline scope notes that travel with the change.
- **Except: adoption reviews, metric reads, other dated look-it-up checks and owner-only steps are never issues in this repo** (no `Needs you` issues either). It is public and they carry business numbers; they are issues in the private repo `Laer-Smart/follow-ups`, added to the Follow-ups project (never drafts) with Status, Area, Owner and (when dated) Due set. Recipe: `.claude/docs/follow-ups-project.md`.

## Working speed

- **Default to inline; use a subagent only for parallelism, isolation or context hygiene.** At most 5 PRs in flight. Builders hand back at the open PR and a fresh `shipper` ships it; no agent waits with a large context. Sonnet for mechanical work, Opus for judgment, never Fable. Read `.claude/docs/agents.md` before any `Agent` call.
- For risky changes (auth, payments, migrations, deploy pipeline), **must** use `EnterWorktree` — reverting a worktree is free. See `.claude/agents/engineer.md` for the enforced path list.
- For "wait until X" (long builds, CI, deploys baking on prod), use `ScheduleWakeup` (270s if cache-warm matters, 1200s+ for genuine waits). Never busy-poll with sleep.
- **After a multi-agent session, reap orphans and remove done worktrees — parallel agents cook the laptop.** Diagnose a slow box with `uptime` + `ps aux -r | head`, run `scripts/reap-orphans.sh` (dry run) then `--force`, and `git worktree unlock` then `git worktree remove` finished agents' worktrees. Full playbook in `.claude/docs/local-dev.md` ("Orphaned process hygiene").
- If you keep approving the same read-only Bash commands, suggest `/fewer-permission-prompts`.
- **Report tight.** State each outcome in one line; skip the "what I did / what changed / what's next" recap unless asked for status — Alexander reads the diff and PR body, don't re-narrate them. The exception is confirming a risky/destructive step first — that's safety, not chatter.
- **Every PR/issue/run mention gets a full clickable URL** (`https://github.com/2anki/server/pull/NNNN`), never a bare `#NNNN`. Reports are read in a terminal and clicked through.

## Process

- **When Alexander asks for a change or a ship, the work ends done, not handed back.** No rule in this harness may stop a run and wait for him, except these four (the carve-outs every other harness doc cites). Everything else is fixed on the branch and the run continues, and no new cap or stop gets added. This does not override hook denials, the merge gate, or the never-skip-safety rules: a denial is fixed on the branch, never routed around.
  - A value only he holds: a prod secret, a Google or Stripe dashboard login, a payment card, or whether to take a third-party bump that fails, has an open finding after `/security-review`, or is held in `.claude/rules/dependencies.md`, pinned under `pnpm.overrides` in `package.json`, or on the security-surface or install-time-build list in the dependabot worker (the fix lives upstream, not on the branch).
  - Incurring new spend (a new paid service, plan, model, or paid batch run) needs his approval.
  - A destructive, irreversible action. An unverified assumption on a rail path (auth, payments, migrations) counts, because a wrong guess there is not undone by a revert.
  - A confirmed secret exposure or auth bypass found mid-run: halt and tell him.
  - Why: 2026-10-15, a two-round review cap in `/ship` stopped a CI-green, security-clean PR with every finding fixed; he merged it by hand hours later while a paid campaign ran unattributed.

- **A `feat:`/`fix:`/`perf:`/`refactor:` PR says who else it reaches.** Its `## Who else this reaches` section lists every population the changed code is reachable from, a reachable one with its test and an unreachable one with the reason, and an "unchanged" claim names its test (`.claude/agents/engineer.md` step 10; the `/ship` reach reviewer enforces it, and the merge hook denies a `src/` or `web/src/` diff without it).
- **A zero, a null, or a silence is not evidence until you have shown the sensor could have produced a non-zero reading.** State what a positive result would look like and confirm the query can return one.
- **A note on the board, a PR description or memory is not production state.** Before telling Alexander that a flag is on, an experiment is running or a version is live, read it from production (`/api/version`, the `features` the session endpoint `/api/users/debug/locals` returns, `/api/ops/flags` when signed in to ops, or the `feature_flags` table read-only) and say where the reading came from.
- **Name the table or event every number comes from, and what one row means.** A purchase is not a user; an entry-point impression is not an activation; a conversion recorded at an intermediate stage is not a card the user received. On 2026-10-01 an Apple in-app-purchase counter read as a user count nearly deleted a growing feature.
- Pick the most likely reading, state the assumption in one line, and proceed. Ask only at the four halts in the bullet above; otherwise a question is a stall, and two in one session means the defaults need fixing, not the user.
- **Execute, don't menu.** When the answer is a sequence of mechanical steps with one obvious path (a worktree conflict, two named stashes, an install), do it; never hand Alexander "option A vs option B" for glue. Confirm only destructive or irreversible steps (force-push, `branch -D` on unmerged work, destructive prod or DB changes). Standing exemption, only in `/ship` step 1: `git push --force-with-lease` to this PR's own branch after a rebase, never `main` or another author's branch. A rejected lease means someone else pushed: fetch, re-read, and never retry with plain `--force`.
- **Harness improvement found via audit or incidental discovery (`.claude/`, `CLAUDE.md`, `.github/`): ship it as its own PR, never folded into feature work.** An agent never weakens or removes a gate, hook or check on its own initiative; that takes Alexander's explicit ask.
- Every changed line should trace directly to the user's request. If a diff includes lines that don't connect back to what was asked, remove them before committing.
- TDD by default: failing test → verify it fails for the right reason → simplest pass → refactor. If Alexander explicitly asks to skip tests, skip them and say so in the PR body; never skip unprompted. First rewrite a vague task into a verifiable goal — "fix the bug" → "write a test that reproduces it, then make it pass"; "add validation" → "test the invalid inputs, then make them pass". A strong success criterion lets you loop unattended; a weak one ("make it work") forces a round-trip.
- Outside-in testing. Mock only external dependencies (HTTP, third-party APIs, email) — never internal services.
- A passing suite is not proof of correctness — review affected user flows for regressions before committing.
- Before declaring a task done, strip scaffolding, debug logs, and temporary code added during implementation.
- When the user asks to test a PR locally, get the branch checked out in the **main repo** (`gh pr checkout <n>`) and stop — the user starts `pnpm dev` from their own terminal. Don't launch a dev server yourself.
- **Before dispatching work on a GitHub issue, check whether it's already fixed**: `git log -S` the condition it names, or the commit its history references.
- A set a spec or brief enumerates (marker syntax, block types, thresholds) is **closed**: an agent extending it flags the extension as a decision in its report, never ships it silently.
- Writing an agent brief? Keep dictated PR text apart from behaviour rules, point it at `.claude/docs/shell-hooks.md`, and trace every layer of any pattern it says to mirror: `.claude/docs/agents.md`.

## Gotchas

- **A model swap on a paid inference path ships with a cost-envelope check, before and after — no exceptions.** Re-read every budget tuned to the old model (`max_tokens` ceilings, chunk sizes, retry loops that re-bill on truncation) before merge, and schedule day-1 + day-2 spend reads at merge time. The Sonnet 5 rollout history and the checklist: `.claude/docs/prod-ops.md`.
- **Never lower or remove a production safety limit on an inference. Find the evidence that set it, in the runtime record, first.** `git log -S` the value **and** read pm2/GC logs and crash traces — a commit message says what was intended, only the logs say what production did, and one snapshot of current state is not history. When someone questions a limit you changed, re-open the runtime evidence. The 2026-07-29 heap-ceiling trap and the pm2 `node_args` / `NODE_OPTIONS` / `max_memory_restart` facts: `.claude/docs/prod-ops.md`.
- **Oxc binding still missing after the worktree install** (see "Run it" for the install itself)? Re-run `pnpm install --force` or `pnpm rebuild` — never hand-fetch the native `.node` or `pnpm add -w @oxfmt/...`. Full incident detail and the why lives in `.claude/docs/parallel-pr-coordination.md` (first table row) — don't duplicate it here.
- **Can't run `oxfmt` locally? Format defensively, don't push and let CI bounce you:** match the file's conventions exactly (`.claude/docs/local-dev.md`, "Toolchain PATH").
- **Run `pnpm format:check`, the exact tree-wide CI command, before every push; a per-file `oxfmt` run is not the CI check.** Never merge while any check is FAILURE. If `main`'s `static` is red, fix the whole tree in one `style:` PR (`pnpm exec oxfmt -c .oxfmtrc.json --threads 1 src web/src`) and merge it first.
- Per-machine `.git/hooks/pre-push` must not run `lint:fix` — it dirties unrelated files on every push. Detail in `.claude/docs/local-dev.md`.
- The Ankify feature is gated to users with `users.patreon = true` (lifetime), `users.ankify_access = true` (per-user comp grant), **or** an active `subscriptions` row whose `stripe_product_id` matches `AUTO_SYNC_PRODUCT_ID`. Use `hasAnkifyAccess` from `src/lib/ankify/access.ts` (single source of truth); don't reintroduce hard-coded emails.
- **Two distinct paid gates — `isPaying` vs `hasAnkifyAccess` — don't conflate them.** `isPaying` (`src/lib/isPaying.ts`, read off `res.locals`) = ANY active paid subscription; it exempts the monthly card limit (100) and PDF print limit (1). `hasAnkifyAccess` (`src/lib/ankify/access.ts`) is the stricter Ankify/Auto-Sync gate (lifetime `patreon` OR `ankify_access` comp OR active Auto-Sync-product subscription). **Mindmaps are TIERED across both:** free `3` maps / `50` nodes → subscriber (`isPaying`) `25` / `250` → `hasAnkifyAccess` unlimited (`SUBSCRIBER_MAP_LIMIT`/`SUBSCRIBER_NODE_LIMIT` in the mindmap use cases; the `MindmapLimitError` carries the caller's actual applicable cap, and the client renders it via a `{{limit}}` i18n placeholder). When adding a paid perk, decide which gate it belongs to — a normal monthly subscriber has `isPaying` true but `hasAnkifyAccess` false.
- **`STRIPE_SYNC_ON_STARTUP` is `false` on prod — nothing repairs a drifted `subscriptions` row.** A path that fails to deactivate a row on cancellation leaks paid access permanently (#3862). Prefer `users.ankify_access` over a synthetic `subscriptions` row for comps. What the sweep does when it is on: `.claude/docs/prod-ops.md`.
- Notion webhook receiver in `routes/AnkifyWebhookRouter.ts` is mounted and fully implemented (HMAC-verified, access-gated, dispatches a `trigger: 'webhook'` sync) but unfed: Notion-side auto-registration is deferred, so no production webhooks reach it and polling at 5 min carries the story today. See `src/lib/ankify/FEATURE.md` for the secret/registration shape.
- **The prod deploy build (`tsc -p .`) typechecks tests; Vitest does not.** After any interface change, run `tsc -p . --noEmit` and grep `src/**/*.test.ts` for object literals typed as that interface, or the deploy fails with CI green.
- **A CI `static` type error you can't reproduce** usually means stale local `node_modules`: reproduce it in a fresh worktree with `pnpm install` before calling it a false positive.
- Netlify deploy previews 301 to prod (`netlify.toml` force-redirects `/*`); do visual review with `pnpm dev` on the branch.
- The prod box checks out this repo at `/home/alemayhu/src/github.com/2anki/2anki.net` (legacy name).
- **A failed blue-green deploy still poisons the disk under the live process** — the old color keeps serving from memory while the broken build sits on disk, and the next restart for any reason crashloops into a 502 (the 2026-08-06 outage). Since #4021 a failed gate restores last-good, but read the failed run's log to confirm the restore succeeded before restarting anything. Diagnosis tell and emergency recovery: `.claude/docs/prod-ops.md`.
- **Bot reviews check code patterns, not runtime lifecycle.** Check signed-URL expiry, OAuth refresh, cache TTLs and token rotation yourself on anything that consumes an external URL or a time-bound credential.

## The trio

Three core sub-agents in `.claude/agents/` — `engineer`, `designer`, `pm`. Default: `pm` produces a spec → `designer` validates UX (only if user-facing) → `engineer` implements and ships. For tiny fixes, skip to engineer. The supporting cast and the trio conventions: `.claude/docs/agents.md`.

## Trio review

The trio is **opt-in**: run `/trio <task>` for pricing, payment, onboarding, signup, cancel-flow and new-surface work, or whenever a product question is real. It is three agents at five to eight minutes each, so it is not the default for a bug fix, copy tweak, instrumentation change or refactor — those go straight to the engineer. The synthesis format and the surface-lifecycle obligations live in `.claude/commands/trio.md`; the preview-route rule for visual disagreements lives in `.claude/agents/designer.md`.

## Spec lifecycle

Specs live in `Documentation/specs/` only while a feature is in flight: `/spec-draft-pr` opens a **draft** PR on a `<type>/spec-<slug>` branch (never `docs/spec-<slug>` — it can't graduate to `feat:`/`fix:`), `/implement` takes that same PR over, and the spec is `git rm`'d before the final push. Never open a separate implementation PR alongside a spec PR. Full workflow and how to recover a squash-merged spec's text: `.claude/docs/spec-lifecycle.md`.

## Surface lifecycle

A new `feat:` surface (a distinct user-facing capability) ships with two things in the same PR: a usage analytics event that fires when the surface is used, and a T+30d adoption-review issue in the private repo `Laer-Smart/follow-ups`, on the Follow-ups project, created at merge with the review date in the title, never a public issue (`.claude/docs/follow-ups-project.md`). At that review the verdict is binary: **keep or remove**. Silence is removal.

**A T+30 threshold is only as good as its denominator, and a wrong one does not fail loudly.** Before a keep/kill rule is written down, the review item states the reachable population and its query, a power check on any support- or email-volume condition, and whether the usage event can see passive use: `.claude/docs/follow-ups-project.md`. Silence is removal, so a denominator that is too wide deletes working surfaces on the strength of a confident wrong number.

One new surface in flight at a time: the next waits for the previous one's day-7 prod check and a usage signal.
