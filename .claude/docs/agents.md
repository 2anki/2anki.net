# Subagents, briefs and the trio

Read this before any `Agent` call, before writing a brief for one, and before running `/trio`. Moved out of the always-loaded `CLAUDE.md` on 2026-12-11; `CLAUDE.md` keeps the one-line rules and points here for the detail.

## Whether to spawn one

- **Default to inline. Reach for a subagent only for parallelism, isolation, or context hygiene — never for single-task speed.** For ONE sequential task, inline is *faster*: a subagent pays a tax inline doesn't — fresh-worktree `pnpm install` (both workspaces), cold context re-reading every file from scratch, and a branch reconcile at the end. Same coding work, more setup. Subagents earn their cost only when the work is genuinely parallel (N independent tasks at once — a trio, a multi-PR fan-out), when isolation is required (risky auth/payments/migration edits in a worktree), or when keeping the main context lean matters. If you already know the files and the change is a single edit-and-test loop, do it inline.
- For research spanning 3+ queries (where is X defined, what touches Y), spawn `Agent(subagent_type=Explore)`. If the result isn't immediately needed, run it with `run_in_background: true` and keep editing.
- **Multi-agent adversarial review (ultracode/Workflow) is for high-blast-radius surfaces only** — parser core, payments, auth, migrations — where execution-verified skeptics catch what CI can't (#3908: 22 confirmed findings, exactly 1 of which CI caught). Small fixes, copy, deps, ops buttons run lean: inline implement + single review. The review pass runs **before** `gh pr ready`, on the draft.

## Which model

**Match the model to the job on every `Agent` call.** Agent frontmatter uses the floating aliases (`opus`, `sonnet`, `haiku`), never a dated model id, so each agent tracks the newest model of its tier without a hand edit. `haiku` for grep-and-list sweeps, `sonnet` for checklist reviews and for pulling and summarizing data (`conversion-funnel-analyst`), `opus` for implementation, product judgment, hunting bugs or contradictions across files (`harness-auditor`), and anything that gates a merge (`/ship` reviewers, `migration-reviewer`). A job that fits two tiers takes the higher one. A plugin agent's pinned model is overridden with `model:` when its job outranks the pin. A fork always runs on the caller's model and ignores `model:`, so use a non-fork `subagent_type` when the tier matters. Tune `effort:` before switching tiers: checklist agents (`a11y-reviewer`, `support-triage`, `dead-code-auditor`) run `effort: low`; every other agent keeps the default. `model: fable` is for a measured shortfall of Opus at `xhigh`, not a default.

## Writing the brief

- When writing an agent brief, keep dictated PR/commit text and agent-behavior rules (don't merge, halt conditions) in **separate** paragraphs — a subagent pastes anything adjacent to "the body should say X" into the public PR body verbatim. After any agent opens a PR, skim the body before handing it over.
- Point a subagent brief at `.claude/docs/shell-hooks.md` instead of restating the shell rules.
- When writing an agent brief that says "mirror pattern X" (an existing route, use case, or feature), first find every layer X actually has — not just the layer the task names. A backend route mirrored from another backend route can still ship with no way to trigger it if the pattern's UI half goes unchecked (see the `code-quality.md` ops-command row). Grep for the sibling's full call chain, frontend included, before scoping the brief.

## The trio

Three core sub-agents in `.claude/agents/` — `engineer`, `designer`, `pm` (their descriptions load from agent frontmatter):

Default: `pm` produces a spec → `designer` validates UX (only if user-facing) → `engineer` implements and ships. For tiny fixes, skip to engineer.

**Supporting cast** (specialists, invoke by name): conversion-funnel-analyst, seo-content, seo-specialist, prod-incident-responder, migration-reviewer, support-triage, a11y-reviewer, test-writer, dead-code-auditor. Each one's description and when-to-use lives in its `.claude/agents/*.md` frontmatter and loads into the session's agent list — don't duplicate them here.

Trio conventions: be opinionated (one recommendation, not five options); specs fit on one page; say what *not* to build; reply to support email *as a draft for Alexander to send*, saved as a `.txt` file in Downloads (`.claude/docs/support-email.md`).

The synthesis format and the surface-lifecycle obligations live in `.claude/commands/trio.md`; the preview-route rule for visual disagreements lives in `.claude/agents/designer.md`.
