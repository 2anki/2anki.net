# AnKing Basic for 2anki

This directory contains the editable source of a standalone Anki note type.
2anki adapted [Basic-AnKing by AnKing-VIP](https://github.com/AnKing-VIP/AnKing-Note-Types/tree/4d3330297dd3b3bfa06c6a53273fb5664213350b/Note%20Types/Basic-AnKing) on 2027-01-01.

The template in this directory is licensed under the [GNU Affero General Public License, version 3](LICENSE).
You can copy, modify and redistribute it under those terms. It comes without warranty.
The original project is available from [AnKing-VIP](https://github.com/AnKing-VIP/AnKing-Note-Types).

## Changes on 2027-01-01

2anki kept the four original fields, centered question and answer, and color-coded notes.
The adaptation uses Anki's standard field references and native HTML disclosures.
It replaces add-on filters, JavaScript handlers and shortcut buttons. It omits the
timer, dictionary requests, tag controls, tracking of key presses, logo and media.
The styles use local fonts, adjust to small screens and support night mode.
Both sides carry a source link. The stylesheet carries the full license.

## Use the source in Anki

1. Create a new Basic note type called **AnKing Basic (2anki)** with one card.
2. Put these fields in order. Use **Front**, **Back**, **Personal Notes**, and **Missed Questions**.
3. Use [front.html](front.html) for the question and [back.html](back.html) for the answer.
4. Append [source.html](source.html) to both sides. Replace `__SOURCE_URL__` with the public permalink to this directory at the revision you use. The permalink includes the full Git commit ID.
5. Use [style.css](style.css) for Styling. Append the complete [LICENSE](LICENSE) inside a CSS block comment at the end.

These steps require only a text editor. The exported note type contains the resulting
HTML and CSS in editable form. There are no scripts, build tools, fonts or media to install.
If you share changes, keep the notices, identify and date your modifications,
and provide the corresponding source for your version under the same license.
