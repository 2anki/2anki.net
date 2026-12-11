# Browser attestation gate

Any PR that touches `web/src/` cannot be merged via `gh pr merge` unless the PR body carries one of two attestation forms. The gate is enforced by `.claude/hooks/check-browser-attestation.py`, which runs as a PreToolUse Bash hook alongside `check-merge-status.py`.

## When the gate fires

The hook intercepts every `gh pr merge <n>` command and fetches `gh pr view <n> --json number,url,author,body,files`, then the PR's full file list over REST (`merge_command.changed_files`; `gh pr view` alone stops at 100 files). It fires — and blocks the merge — when:

- At least one file in the PR diff starts with `web/src/`, **and**
- The PR body does not satisfy the attestation (see below).

## What to write in the PR body

Add a `## Browser check` section to the PR body before merging. Tick both boxes after you've verified them:

```
## Browser check
- [x] Golden path on localhost:3000
- [x] No console errors at 375px
Notes:
```

Both checkboxes must be ticked (exact strings, case-sensitive). Unticked (`- [ ]`) or absent lines are treated as unverified.

## The out-clause

For PRs that touch `web/src/` but have no runtime-visible effect (pure type changes, dead-code deletion, internal constants), use the out-clause instead of the checkboxes:

```
Browser check: not applicable — <reason>
```

The body must contain `Browser check: not applicable —` exactly: a space, then the em dash (U+2014). A full stop after "applicable" (`Browser check: not applicable.`) is refused, and so is a hyphen or an en dash in place of the em dash. The reason is free-form. Examples:

- `Browser check: not applicable — type-only change, no rendered output`
- `Browser check: not applicable — deletes an unreachable code path`

## Bypasses

The hook exits 0 (allow) without checking the body when:

- **Dependabot author** — `author.login` is `dependabot[bot]` or `app/dependabot` (`gh` reports either, depending on the call).
- **Changelog-only diff** — every `web/src/` file in the diff lives under `web/src/pages/WhatsNewPage/changelog/`.
- **No `web/src/` files** — the diff contains no files under `web/src/`.

A tooling error no longer allows the merge: since #5193, when `gh pr view` is missing, times out or fails, the hook denies, because an unread PR cannot be gated. A human merges from the GitHub UI, where the hook does not run.

## How the check works

`check-browser-attestation.py` is a PreToolUse Bash hook. It reads the `tool_input.command` from stdin (standard Claude hook protocol) and acts only on merge commands. It accepts only the exact command `/ship` runs, `gh pr merge <n> --repo 2anki/server --squash` (or `--repo 2anki/2anki.net`), and denies every other merge attempt (`merge_command.is_gh_pr_merge`; `.claude/docs/autonomous-shipping.md` lists the rules). It then calls `gh pr view <n> -R <that repo> --json number,url,author,body,files` synchronously, lists the PR's files over REST, and inspects the result. If `gh pr view` fails, or its `url` is another repo's PR or another PR, it denies; if only the REST list fails, it checks `gh pr view`'s first 100 files as before. If the result is present and the body does not satisfy the attestation, it returns `permissionDecision: deny` with a diagnostic message listing both options.

The hook does not auto-write or modify the PR body. Attestation is honor-system — the gate confirms the words are there, not that the engineer ran the app.

## Machine-backed attestation — the golden-path spec

`web/tests/golden-path.spec.ts` turns the two checkboxes into a real run. It drives the golden path at a 375px viewport with the backend mocked at the network edge, and fails on any console error or uncaught page error — exactly what the checkboxes claim. Run it as the evidence behind the attestation:

```
pnpm --filter 2anki-web test:golden-path
```

A green run is the substance behind ticking `- [x] Golden path on localhost:3000` and `- [x] No console errors at 375px`. The spec is deterministic (every `/api/**` call is fulfilled from a fixture — no real Notion/Stripe/backend, no secrets), so it can be run locally or in CI.

### Decision: warn, not block (for now)

The spec is **not** wired into the merge gate; the hook stays **honor-system** — a flaky e2e blocking every `web/src/` merge is worse than the gap it closes. Promote it to a blocker only after it runs green across several web PRs (start as a non-required CI job): then make it a required check, or teach `check-browser-attestation.py` to confirm a recorded pass. Until then it's a trusted run an engineer can point to. Do not change the hook's blocking behaviour when adding the spec.

## Connection to CLAUDE.md

This gate makes browser verification machine-checkable at merge time (an honest "browser verification unavailable" note is permitted when the environment genuinely cannot run one — the out-clause above is that note's enforced form). It does not replace the judgment call — it enforces the moment of confirmation.

When browser verification isn't readily available in the environment (no Chrome channel, no dev-server access) and the change is a small, well-tested, exact mirror of an existing already-shipped pattern, say so plainly in the PR's browser-check section and move on — don't burn multiple tool calls hunting for an alternate browser binary or a workaround, especially after the user has already signaled urgency. State the honest limitation once; let the human verify if they'd rather do that than wait. (Moved here from `CLAUDE.md` Process on 2026-12-11.)
