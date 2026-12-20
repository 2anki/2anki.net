# Repository instructions

This repository is the 2anki.net Express and TypeScript server. The sibling `web/` workspace contains the frontend. The product goal is to make creating clean Anki flashcards from study material simple, fast, and beautiful.

## Start here

- Read `README.md`, `CONTRIBUTING.md`, and the relevant feature documentation before making a change.
- For non-trivial work, use [`CODEX_WORKFLOW.md`](./CODEX_WORKFLOW.md) as the task router. It has task-specific playbooks and verification guidance.
- Each source layer has additional architecture guidance in `src/{routes,controllers,usecases,services,data_layer}/CLAUDE.md`. These files contain project rules and apply regardless of which coding assistant you use.
- For feature-specific behavior, consult the corresponding `FEATURE.md` and `Documentation/` pages. Read `VOICE.md` before changing user-facing copy and `DESIGN.md` before changing product UI.
- `CLAUDE.md` and `.claude/` contain Claude-specific automation plus repository knowledge. Codex does not inherit Claude commands or hooks; read the referenced technical docs when their subject applies, but do not invoke Claude-only workflows as though they were available.

## Shared checkout and side effects

- Before any write or Git operation, inspect `git status --short --branch`, staged and unstaged diffs, and untracked paths. Preserve work that predates the task. Never stash, reset, clean, overwrite, checkout another branch, remove a worktree, or kill processes to make a task easier. If requested work overlaps existing edits and cannot be isolated safely, stop and report the conflict.
- Do not change branches, commit, push, open or edit a PR, merge, deploy, send messages, or modify production state unless the user explicitly asks for that action. A request to implement code does not by itself authorize those steps.
- Do not access or mutate production data or trigger paid third-party activity unless the user explicitly asks for the specific operation. Do not expose secrets, personal data, or business metrics in output, files, logs, or commits.
- Ask before installing software, adding or changing dependencies, changing persistent access or security settings, or applying a database migration to a shared database. Never run a migration against production.
- Do not interrupt other agent sessions or processes. Do not run broad cleanup or orphan-reaping commands as routine task cleanup.

## Development

- Use Node `>=22.23.4` and `pnpm@10.18.2`; do not use npm or yarn.
- Install dependencies with `pnpm install`. Start both workspaces with `pnpm dev`, or only the server with `pnpm dev:server`.
- Run a focused test with `pnpm test <path>` (do not insert `--` before the path). The project uses Vitest and colocates `*.test.ts` files with their source.
- Useful checks: `pnpm typecheck`, `pnpm arch`, `pnpm lint`, and `pnpm format:check`.
- TypeScript scripts run with `pnpm exec tsx <script>`.
- A fresh git worktree needs dependencies. `scripts/worktree-setup.sh` installs them, so get explicit approval before running it; do not start checks that require missing dependencies until then.

## Task-specific project references

- Bug reports: read `.claude/docs/first-time-fix.md` before diagnosing; trace the user's actual route, worker, or trigger and every construction/call site.
- Dependencies: read `.claude/rules/dependencies.md` before changing manifests or lockfiles.
- Security and tests: read `.claude/rules/security.md`, `.claude/rules/testing.md`, and `.claude/rules/code-quality.md` for the applicable change. CI and the existing project checks are the enforcement source; prose is not a substitute for running relevant checks.
- User-facing web changes: read `.claude/docs/i18n.md`, `.claude/docs/changelog.md`, and `.claude/docs/browser-attestation.md` when applicable; preserve locale and analytics parity and use `VOICE.md`.
- Database changes: read `src/data_layer/CLAUDE.md` and `.claude/docs/local-dev.md`. Include a migration and regenerated Kanel types in the same change; never hand-edit generated types. Confirm the database is local before any operation that applies a migration.
- Production operations, limits, or paid inference paths: read `.claude/docs/prod-ops.md`. Treat a code change and an operational action as separate authorizations.
- Auth, payments, subscriptions, webhooks, external APIs, deployment, CI, or hooks: read the matching security and operational docs before editing. Do not weaken protections or skip review gates.

## Architecture and implementation

- Keep the normal dependency flow: routes wire paths and middleware; controllers handle HTTP; use cases orchestrate business logic; services contain reusable domain behavior; repositories in `src/data_layer/` own database access.
- Do not import Knex outside `src/data_layer/`. Do not edit `src/data_layer/public/` by hand; regenerate its Kanel types after applying schema migrations.
- Add or update tests for behavior changes. Prefer tests at the route or use case boundary and mock external systems, not internal collaborators. Never delete or weaken tests just to make checks pass.
- Treat user input as untrusted. Use parameterized database queries, validate uploaded files and archive entries, sanitize rendered HTML, verify webhook signatures, and route outbound user-provided URLs through the existing SSRF protection. Never expose secrets, credentials, or sensitive production data in code, fixtures, logs, commits, or local notes.
- User-facing changes should follow the existing localization and copy patterns. Check the applicable docs for locale parity, changelog entries, and analytics events.
- Keep changes scoped to the request. Do not change an existing hook, CI gate, security check, or dependency policy unless the request explicitly calls for it.

## Before finishing

- Run the focused tests and checks relevant to the changed files, and report exactly what passed or was not run.
- Review the diff for accidental changes, generated files, debug output, and sensitive data.
- Do not claim a production change, deployment, or external action succeeded without checking its actual result. Use documented project procedures for production operations.
- Report the actual verification evidence and remaining uncertainty. A green unit test does not establish that the user's runtime path reaches the changed code.
