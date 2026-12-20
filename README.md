<p align="center">
  <img src="web/public/mascot/Notion 1.png" width="140" alt="2anki mascot" />
</p>

# 2anki.net

[2anki.net](https://2anki.net) helps you turn your Notion pages, HTML, Markdown, and other study material into Anki flashcards. Drop something in, get a clean `.apkg` deck back — no fuss.

## Why 2anki?

We're not replacing Anki or Notion — we're building a bridge between them. Drop in what you're studying, get a deck back.

- Free to use, no technical skills required
- Multi-format: Notion pages (via API or HTML export), PDF, Word (docx), PowerPoint, Markdown, HTML, CSV, Excel (xlsx), EPUB, Kindle clippings, Quizlet exports, and zip bundles
- Image occlusion and photo-to-deck for diagrams and handwritten notes
- Toggle lists become cards, cloze deletions work out of the box
- Embeds, audio, images, code blocks, and LaTeX carried over
- Self-hostable if you hit the free-tier quota
- No VC funding — sustained by paying subscribers and lifetime users

## Apps

2anki runs in any browser, and there's a native app for **iPhone, iPad, and Mac** — free on the App Store. Files are parsed on-device; sign in for AI deck generation and Notion sync. See [2anki.net/app](https://2anki.net/app).

## Getting started

```bash
git clone https://github.com/Laer-Smart/2anki.net.git
cd 2anki.net
pnpm install
touch .env
pnpm dev
```

The server starts on `http://localhost:2020` and the frontend on `http://localhost:3000`. For server-only work: `pnpm dev:server`.

## How we develop

Every change that touches user-facing behavior goes through a **product trio** — three AI agents (PM, Designer, Engineer) working in parallel at the center of the loop. Alexander (lead developer) is the human in the loop: he sets direction, approves specs, and merges PRs. The goal is to catch bad assumptions before engineering time is committed.

<p align="center">
  <img src="web/public/trio-flow.svg" alt="2anki product trio kaizen loop — signal to ship in hours" />
</p>

The trio is powered by Claude subagents in `.claude/agents/`. Use `/trio <task>` to invoke all three in parallel on any prompt.

### Codex and ChatGPT

This repository also supports Codex and ChatGPT coding workflows. Start with the root [`AGENTS.md`](./AGENTS.md), which provides shared repository instructions and points to the relevant architecture and feature docs. For non-trivial work, follow [`CODEX_WORKFLOW.md`](./CODEX_WORKFLOW.md) for task routing and verification. Codex loads `AGENTS.md` as project guidance; no repo-specific Codex settings or credentials are required. Claude users can continue using `CLAUDE.md` and `.claude/` unchanged.

## Contributing

We'd love your help! See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to get started, run the test gate, and submit a PR.

## License

The code is licensed under the [MIT](./LICENSE.md) Copyright (c) 2020-2026, [Alexander Alemayhu](https://alemayhu.com). See [CREDITS.md](./CREDITS.md) for contributors.
