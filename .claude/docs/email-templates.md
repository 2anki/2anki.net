# Email template rules

All templates live in `src/services/EmailService/templates/`. The reference is `inactivity-warning.html` — every other template must match it structurally.

## Required in every template

**Header row** — text wordmark, identical in all templates. No logo image: SpamAssassin scores a short HTML email that carries an image (`HTML_IMAGE_ONLY_*`):
```html
<td class="email-header" style="text-align: center; padding: 24px; border-bottom: 1px solid #e5e7eb; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 24px; font-weight: 700; color: #1f2937;">2anki</td>
```

**Dark-mode block** (inside `<style>`):
```css
@media (prefers-color-scheme: dark) {
  body { background-color: #1a1a1a !important; }
  .email-card { background-color: #111827 !important; }
  .email-header { color: #f9fafb !important; border-bottom-color: #374151 !important; }
  .email-body p { color: #f9fafb !important; }
  .email-cta a { background-color: #60a5fa !important; }
  .email-footer { color: #6b7280 !important; border-top-color: #374151 !important; }
}
```

**Responsive block** (inside `<style>`):
```css
@media only screen and (max-width: 600px) {
  .email-card { width: 100% !important; padding: 0 !important; }
  .email-body { padding: 24px 16px !important; }
  .email-header { padding: 16px !important; }
  .email-footer { padding: 12px 16px !important; }
}
```

**Footer row** — the site link on its own line, then the tagline as its own sentence, identical in all templates (commercial templates add `<br />` after the tagline, then the unsubscribe link):
```html
<a href="https://2anki.net" style="color: #9ca3af; text-decoration: none;">2anki.net</a><br />
Turn what you study into Anki flashcards.
```

## Color palette

| Token | Hex | Use |
|---|---|---|
| CTA button (light) | `#3b82f6` | All action buttons |
| CTA button (dark) | `#60a5fa` | Dark-mode override |
| Body text | `#374151` | Paragraph copy |
| Muted / footer | `#9ca3af` | Footer, fine print |
| Card background | `#ffffff` / `#111827` | Light / dark |
| Border | `#e5e7eb` / `#374151` | Light / dark dividers |

## Copy rules (per VOICE.md)

- No em dash and no en dash anywhere in an email: subject, `<title>`, body, button, fine print, footer, alt text, plain-text part, in every language. The owner reads them as machine-written. Do not swap one for a spaced hyphen, a colon chain, a middle dot or parentheses; rewrite the sentence as two short ones, or a question and an answer. Hyphens inside words and URLs are fine. `EmailCopyHasNoDashes.test.ts` enforces it over the i18n catalogs, the templates and every rendered send.
- Subject and body agree for every variant. An email whose body changes with the recipient picks a subject per variant, unless the subject names only what every variant shares (the inactivity warning names the deletion and its date, with or without a deck).
- Sentence case on button labels — "Verify email", "Log in", "Reset password", "Download deck"
- No "my" in button labels — "Verify email" not "Verify my email"
- Sign-off: "The 2anki Team" — no "Happy learning", no "Happy studying", no exclamation marks
- Transactional emails (auth, deck delivery, subscription) do not need an unsubscribe footer
- Commercial emails (those containing an upgrade, pass, or upsell pitch) **must** carry the unsubscribe footer link and their send paths **must** exclude `email_preferences.marketing_opt_out = true` users

## Commercial templates (must carry unsubscribe footer + marketing_opt_out filter)

The following templates contain an upgrade or upsell pitch — each is subject to the commercial email rule:

1. `re-engagement.html` — uses `{{unsubscribeUrl}}`; send path: `sendReEngagementEmails` helper
2. `trial-ended.html` — uses `{{unsubscribeUrl}}`; send path: `SendTrialEndedEmailsUseCase`
3. `abandoned-checkout-recovery.html` — uses `{{unsubscribeUrl}}`; send path: `SendAbandonedCheckoutRecoveryOnExpiryUseCase` (triggered by the `checkout.session.expired` webhook)
4. `pass-ending.html` — uses `{{unsubscribeUrl}}`; send path: `SendPassEndingEmailsUseCase` via `schedulePassEndingEmails` (every 6 h, Week/Semester passes ending within 24 h). Not gated by `outbound_campaign_emails`: the audience paid within the last 120 days, so the bounce risk that flag guards against does not apply; it still excludes `marketing_opt_out` and hard-suppressed addresses. A Semester Pass holder whose renewal is open (`isInSemesterRenewalWindow` and no running pass of another kind) gets the same template with the `semesterPassEnding` copy: renewal first, linking `/account`, then Pro; no Day or Week pass offer. Week Pass holders, and Semester Pass holders whose renewal is closed, get the `passEnding` copy. Both campaigns write the end as a date and time in UTC and say "UTC".
4a. `semester-renewal.html` — uses `{{unsubscribeUrl}}`; same send path and exclusions as `pass-ending.html` (one batch per job tick), for Semester Passes ending 1 to 7 days out, deduped under the `pass_renewal:<pass id>` campaign. Both audiences skip a pass a later pass already extends.
4b. `ai-gift-reminder.html` — uses `{{unsubscribeUrl}}`; send path: `SendAiGiftReminderUseCase` via the `/api/ops/send-ai-gift-reminder` ops command only (no timer). Not a pitch: it names the account's remaining free AI credits and the grant's end, and links `/upload`. It follows the same exclusions as `pass-ending.html` (`marketing_opt_out`, hard-suppressed addresses, deleted accounts) and leaves out paying accounts by the `isPaying` rule (lifetime, active subscription, unexpired pass), whose gift pays only after their plan's credits and dedupes under the `ai_gift_reminder` campaign in `pass_winback_notifications`. Sent in the account's language (en or de).
5. `price-lock-in.html` — uses `{{unsubscribeUrl}}`; send path: removed (the one-time ops send command was retired after the 21 Jun 2026 lock-in window closed). Template retained for reference; no active sender. If revived, the send path must exclude `marketing_opt_out` and suppressed recipients.

The transactional templates (magic-link, reset, convert, convert-link, subscription-cancelled, subscription-scheduled-cancellation) are not marketing emails and do not need the unsubscribe footer.

`inactivity-warning.html` is an account notice, not a campaign: it says when the account will be deleted and that one sign-in keeps it, carries no pitch and no unsubscribe link or `List-Unsubscribe` header, and goes to every inactive account whatever `marketing_opt_out` or the address opt-out say, since the only other choice is deleting the account unwarned. It still skips hard-suppressed addresses, which the dead-address path deletes instead. Send path: `SendInactivityWarningsUseCase`, still behind `outbound_campaign_emails`.

## What NOT to do

- Do not introduce a template partials system or shared HTML fragments
- Do not add images to an email. The one exception is a content image in a long email (the YouTube thumbnail in re-engagement); `EmailServiceImageWeight.test.ts` enforces it
- Do not change `inactivity-warning.html` without also updating this rule and all other templates to match
- Do not add a new email template without the wordmark header, dark-mode block, responsive block, and footer
