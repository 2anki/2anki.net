# Codex workflow for 2anki

Use this as the default workflow for non-trivial development tasks. It is repository-local guidance, not an automatic permission grant. The user’s request and the environment’s approval controls decide which actions are authorized.

## Route the task

Pick one path and follow only its relevant steps:

| Request | Path |
| --- | --- |
| “How does this work?”, audit, or status question | Investigation |
| User-visible defect | Bug fix |
| New capability or behavior change | Feature |
| Internal structure change | Refactor |
| Auth, payment, migration, external API, deployment, CI, or security surface | High risk |
| Review an existing diff or prove a specific claim | Review / verification |

Default to one agent working inline. Delegate only when the user asks, or when independent work truly benefits from parallelism. Never assume another agent or session is idle and never interrupt one.

## 1. Protect the shared checkout

Before writing or running a command that changes Git state, inspect:

```bash
git status --short --branch
git diff
git diff --cached
```

Treat every existing staged, unstaged, and untracked path as belonging to its current owner. Do not stash, reset, clean, overwrite, switch branches, remove worktrees, or terminate processes to clear the way. Make edits only to task-owned paths. If an existing change overlaps the requested edit and cannot be preserved, stop and report the conflict.

Do not create a branch, commit, push, open/edit/mark-ready/merge a PR, deploy, send a message, or mutate production state unless the user explicitly requests that action. An implementation request alone does not authorize those side effects. Do not install software, add/change dependencies, change persistent access/security settings, apply migrations to a shared database, or trigger paid/external calls without explicit approval for that operation.

Fresh worktrees have no installed dependencies. `scripts/worktree-setup.sh` runs `pnpm install` in both workspaces and may force a reinstall; ask before running it. Do not work around this by invoking package managers or downloading tool binaries directly.

## 2. Understand before editing

- Turn the request into an observable outcome. For complex work, state a short plan and the riskiest assumption.
- Trace the real entry point and all relevant callers with `rg`; read nearby code and tests before proposing a new abstraction.
- Read `FEATURE.md` and `Documentation/` for the affected surface. For layer ownership, read the matching `src/{routes,controllers,usecases,services,data_layer}/CLAUDE.md`.
- Treat `CLAUDE.md` and `.claude/` as both Claude-specific automation and a store of project facts. Read relevant docs/rules by topic, but do not invoke Claude-only slash commands, hooks, agents, memory, or settings as if Codex provided them.
- Prefer evidence in code, tests, CI, and runtime wiring over statements in old notes. Flag stale or contradictory docs instead of silently treating them as current.

## 3. Execute the selected path

### Investigation

Stay read-only. Trace route, worker, or job to the behavior in question. Report observed facts separately from inferences, link claims to paths, and say what could not be verified without runtime or external data. Do not make an unsolicited fix.

### Bug fix

Read `.claude/docs/first-time-fix.md` before diagnosing a user-reported bug. Start at the trigger that runs for the user, not at the helper whose name resembles the symptom. Reproduce the reported data shape where possible. Add a regression test, confirm it fails for the right reason, implement the smallest fix, and check every construction/call site that can reach it. Do not call a production issue fixed based only on local tests.

### Feature

Follow the existing API and UI flow. Keep business logic in use cases/services and database access in repositories. Keep cross-surface behavior together: locale parity, server/client analytics names, ops route and UI, and explicit typed response shapes where relevant.

For user-visible web work, read `.claude/docs/i18n.md`, `.claude/docs/changelog.md`, `.claude/docs/browser-attestation.md`, and `VOICE.md` as applicable. Add the appropriate changelog JSON in the same change when required by the changelog guide. For design work, also read `DESIGN.md`.

### Refactor

State which behavior must remain stable. Keep the diff behavior-preserving and focused; do not bundle cleanup or feature work. A claim that behavior stayed unchanged needs tests or other concrete evidence.

### High-risk work

Read the relevant project rules before editing: `.claude/rules/security.md`, `.claude/rules/dependencies.md`, `.claude/rules/testing.md`, `.claude/rules/code-quality.md`, `.claude/docs/prod-ops.md`, `.claude/docs/local-dev.md`, and the relevant layer/feature docs.

- For a schema change, include the migration and Kanel-regenerated `src/data_layer/public/` types in the same change. Never hand-edit generated types. Verify the DB target and obtain explicit authorization before applying a migration to a shared local DB. Never run migrations against production.
- For auth, payments, subscriptions, webhooks, or external APIs, identify trust boundaries, user/data populations, retries, and failure behavior. Use existing wrappers and signature/SSRF protections. No production reads, writes, or paid calls without specific authorization.
- For deployment, CI, or hooks, preserve existing gates. Do not weaken, bypass, or remove a control to make a run pass. Treat a deploy as a separate action requiring explicit authorization.

### Review or verification

Review changed code and tests against the requested outcome, reachable callers, security/data handling, localization, and scope. Report confirmed defects first, with path and line; distinguish findings from unverified risks. For a verification request, name each exact command and its observed result. Do not imply a check ran because CI usually runs it.

## 4. Prove the change

Use the smallest relevant checks, then broaden when shared code or risk requires it. See the command map below. Do not run installs or launch a stack simply because a command is listed.

| Changed surface | Verification |
| --- | --- |
| Docs only | `git diff --check`; inspect Markdown links and changed scope. Application tests are not needed. |
| Server code | Focused test: `pnpm test <path>`; then `pnpm typecheck`. Add `pnpm arch` for dependency/layer changes and `pnpm lint` plus `pnpm format:check` for code edits. |
| Web code | Focused test: `pnpm --filter 2anki-web test:run <path-relative-to-web>`; then `pnpm --filter 2anki-web typecheck`, `pnpm --filter 2anki-web lint`, and `pnpm format:check`. |
| Shared parser, note model, induction helpers, or exporter list | Read `.claude/rules/testing.md`. Run the focused tests and the packaged-deck tests (`.claude/agents/engineer.md` step 9; CI skips those), and leave the full suites to CI. Do not claim full verification until CI's full server and web suites passed on the pushed head. |
| Dependency bump | Read `.claude/rules/dependencies.md`. Run the full server and web suites before claiming full verification; targeted runs are only iteration evidence. |
| User-visible browser path | Read `.claude/skills/verify-2anki/SKILL.md` and the matching feature guide before use. Its launcher starts processes, applies migrations, and runs background jobs against a local DB. Confirm local DB target and port ownership; do not disturb another session. |

If a check cannot run because the required tool/environment is unavailable, report that exact limitation. Do not install anything or alter persistent settings to work around it without approval. A compile or unit test proves only the path it exercises; name the actual user trigger when making a reachability claim.

## 5. Review and hand back

Before reporting completion:

1. Inspect the complete diff, staged and unstaged, for unrelated paths, generated files, debug output, credentials, and private data.
2. Recheck `git status --short --branch`. Separate task changes from pre-existing files, including untracked files.
3. Report what changed, exact verification evidence, and remaining uncertainty. Keep implementation and external operations separate; do not imply a PR, merge, deploy, or production fix exists unless the user requested it and you verified the result.

## Principles

- Prove the behavior at the boundary a user or caller uses, not with a proxy check.
- Prefer the smallest complete change; defer abstraction until repeated code has earned it.
- Use tests for behavior, not implementation details. Mock external boundaries, not internal collaborators.
- Convert lessons that CI can enforce into tests or checks; do not add a check that duplicates an existing gate.
- Do not treat the absence of a warning as proof of safety.
