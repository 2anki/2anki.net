---
title: Note types and templates
description: Browse starter Anki note types, preview them, customize, and download.
---

A note type is Anki's name for the card template: the front layout, the back layout, the CSS, the field list. You can use an existing design in Anki or customize a copy in the browser. The library lives at [2anki.net/templates](https://2anki.net/templates/).

**Plan:** Free for browsing, previewing, and downloading. Creating and saving your own templates needs an account.

## When to use this

- You want a better-looking deck than Anki's default white-on-white card.
- You want a starting point for a custom template. Fork one of ours and edit in the browser instead of writing the HTML/CSS from scratch.
- You want to inspect what fields and styling the n2a-basic, n2a-cloze, n2a-input, or n2a-mcq note types use.

If you just want cards from your notes, you don't have to touch this page. 2anki picks a reasonable default template for every upload. Templates matter once you care about how the cards look.

## Browse the library

Open [Note types](https://2anki.net/templates/). Choose **View all** to see a whole collection. Search by name, subject, or field across every collection, including collapsed cards. Choose a category to narrow the results. **More** includes code, math and science, Notion styles, typed answers, and image occlusion.

- **Community templates** include layouts by other Anki users. Fill in missing code, recall an equation, or choose an answer and flip the card to check it yourself.
- **Your note types** lists your most recently saved designs first. Use the bookmark link next to the filters to jump straight there.
- **Starter note types** include layouts for vocabulary, medical terms, code, and other study material.
- **Official 2anki templates** include the defaults used during conversion and alternative styles such as Material and Only Notion.

Click a sample card to show its answer. Click again to see the front. Choose the expand icon or the template name to see both sides and the field list. You can customize or download the template directly from the preview.

## AnKing templates

Search for **AnKing** to find all 14 adaptations. Each includes an original example. Fill the optional resource fields with your own material.

- **One by one** reveals several blanks with the same cloze number in sequence. Enter `yes` to turn it on or leave the field empty to show all answers together.
- **Overlapping** controls how many neighboring terms stay visible. Enter `1 1 true` to show one term on either side and a marker for each hidden term.
- **IO One by One** uses your image and a list of masks in the **I0** field. Each rectangle uses percentages for left, top, width and height. For example, `5,10,25,12; 65,70,20,15` makes two masks. Open the full preview and choose **Reveal next** on the back. This version uses percentages in place of the original drawing add-on’s format.

Choose the source icon beside the name or **Source and license (AGPLv3)** in the expanded preview to see the editable files and changes. The downloaded card includes the same link on both sides and a copy of the license in Styling. Keep these notices when sharing the template.

## Use a template in Anki

1. Choose the download icon on a template or **Download** in its expanded preview.
2. The browser downloads a `.apkg` file containing the note type.
3. Open the `.apkg` in Anki to import. The note type becomes available for any new deck.
4. In Anki, **Add** a card → pick this note type from the **Type** dropdown.

Templates downloaded this way work with Anki on desktop, mobile, and AnkiWeb. You're not locked into 2anki to use them.

## Customize a template

1. Choose **Customize** on a starter, official, or community template, or **Edit** on one of your saved templates.
2. Edit the HTML for the front and back, then adjust the CSS. The preview updates as you type.
3. Save your template. It appears in **Your note types**.
4. To use it for conversions, choose **Open Card options**, set **Visual style** to **My note types**, then select your saved template for the matching card type. Saving a template leaves your existing settings unchanged.
5. To use it directly in Anki, choose **Download .apkg** and import the file.

When you customize a template, you save a separate copy. The original stays in its collection.

Choose [New note type](https://2anki.net/templates/new) to start with **Blank Basic** or **Blank Cloze**, or select any design to copy it. **Ask Claude** opens the optional AI drafting tools on a paid plan.

Edit the sample values next to the field names. Use **Show answer** or **Show front** to check both sides without switching code tabs. If you need to sign in to save, the sign-in page opens in another tab. Return to the editor to save your draft.

## Common mistakes

- **Editing the template doesn't change existing decks.** Anki imports note types by name. If you've already imported a deck that uses `n2a-basic`, customizing your local `n2a-basic` template on 2anki doesn't push back into Anki. Re-export from 2anki, or edit the note type directly in Anki for existing decks.
- **Deleting an official template.** You can hide it from your view, but the original stays available. Drop in another download anytime.
- **Forgetting to import the .apkg first.** The browser preview is rendered HTML. It's not an `.apkg` until you click download.

## Related

- [Card types](/documentation/cards/card-types/): what kind of card each template produces
- [Card options](/documentation/cards/card-options/): the per-upload conversion settings
- [Glossary: Note type](/documentation/reference/glossary/): the term as Anki uses it
