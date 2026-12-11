# Support email

**Triaging an `.eml`: read the images first.** When triaging a support `.eml`, extract and Read every image attachment before any code investigation — screenshots disambiguate which product surface the user means (e.g. the one-shot converter vs Ankify are different code paths). Treat "see attached" as a blocking read, not decoration.

**Writing an email means creating a `.txt` file in the user's Downloads** — `~/Downloads` on this machine (where `.eml` files land) — not just printing the draft in chat. Use `reply-<name>.txt` for support replies, for review before sending. Follow VOICE.md guidelines — direct, specific, no hedging. Offline Downloads files may carry reporter names/emails; commits, PRs, and issues may not (see `.claude/rules/support-confidentiality.md`).

**Never infer someone's gender, title, or pronouns from their name.** A first name is not evidence. In English, address them by name and use they/them if a pronoun is unavoidable — never "Mr."/"Ms.". In German the formal salutation is **`Guten Tag <full name>,`**, not `Sehr geehrte Frau <surname>` / `Sehr geehrter Herr <surname>`, both of which force a guess. Match the writer's register: if they wrote `Sie`, answer with `Sie`; if they wrote `du`, answer with `du`. (2026-07-28: a German cancellation reply was drafted as "Hallo Frau Hoog" purely on the strength of the first name, and Alexander caught it before it went out.)

**Greeting: open every hand-written support reply with `Hei <name>,`** in English and every other language except German (German keeps `Guten Tag <full name>,` above). Use the name they signed with, exactly as written; if unsure, use the full name from the From line. No name at all: `Hei,`. Never "Dear", "Hi" or "Hello". This covers hand-written replies only; product templates under `src/services/EmailService/templates/` keep their own greeting. (2026-11-01: Alexander changed a drafted "Dear" to "Hei" before sending.)

Additional rule (scope: hand-written support replies; product templates follow the em and en dash rule in `.claude/docs/email-templates.md`, which allows hyphens inside words): **never use dashes (em-dash or hyphen) in support emails.** Dashes split focus and make complex ideas feel fragmented. Use periods and new sentences instead. Example: "Notion changed their export format. Page emoji now lives in a `data-emoji` attribute." not "Notion changed their export format — page emoji now lives in a `data-emoji` attribute."

## Sending

**Support mail goes out from `support@2anki.net` through `himalaya`, never through the Gmail MCP.** The Gmail connector sends from Alexander's personal address, so the customer's reply lands outside the support inbox and the thread never reaches the support `Sent` folder. The `support` account in `~/.config/himalaya/config.toml` is the default account; it holds the IMAP and SMTP credentials, so no secret is needed on the command line. (2026-10-16: a refund offer to a customer went out via the Gmail MCP from the personal address while signed `support@2anki.net`; nothing in this doc had named the tool.)

- Reply to an inbound message by its envelope id so the thread stays intact. `himalaya envelope list` finds the id. After Alexander approves the draft: `himalaya message reply <id> --to <customer address> --body-file ~/Downloads/reply-<name>.txt --save Sent --send`. The reply quotes the customer's message under the body, so the draft holds only the new text.
- A first contact (no inbound mail to reply to) is a file with `From: 2anki Support <support@2anki.net>`, `To:`, `Subject:`, a blank line and the approved body, sent with `himalaya message send --save Sent -- <path>`.
- A customer who replied to a mail that left from the personal address gets the next message from `support@2anki.net` as a reply to their message (set `In-Reply-To` to its `Message-ID` when it is not in the support inbox). Never resend the first message from the second address.
- Send only after Alexander says to send.
