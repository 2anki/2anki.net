# AnKing note types for 2anki

These 13 standalone Anki note types adapt [AnKing-VIP’s note types](https://github.com/AnKing-VIP/AnKing-Note-Types/tree/4d3330297dd3b3bfa06c6a53273fb5664213350b/Note%20Types).
[AnKing Basic](../anking-basic) is the fourteenth layout.
All of these adaptations are distributed under the [GNU Affero General Public License version 3](../anking-basic/LICENSE), without warranty.

## Changes by 2anki on 2027-01-01

The adaptations preserve the upstream field names and order. Each has a distinct Anki model ID.
2anki rewrote the markup and styles for small screens, added original examples, and replaced
the add-on filters and scripts with standard fields, expandable notes and local review controls.
There are no third-party images, fonts, sample decks, remote dictionaries, timers, hotkeys or logos.
The named resources are optional fields for material the learner supplies.
The designs include no lessons or subscription content from the named services.

The overlapping design follows the field convention documented by AnKing-VIP, which credits
[Simple Cloze Overlapper](https://github.com/michalrus/anki-simple-cloze-overlapper).
The local controls here were written independently for these cards.

## Edit or assemble a model

The [model definitions](models.json) contain complete editable HTML for each card side, the theme
and a sample value for each field. The `original` property identifies its upstream folder.
You can use these files directly with a text editor and Anki.

1. Create a Basic note type for `basic` or `image`, or a Cloze note type for `cloze` or `overlap`.
   Use the model name and the fields in `previewData` in their listed order.
2. Join the lines in `front` and `back` with newlines. Insert them into the two template panes.
3. For `image`, append [controls.html](controls.html) on both sides. For `cloze`, append it on
   the back only. For `overlap`, append [overlap.html](overlap.html) on both sides.
4. Append [source.html](source.html) on both sides. Replace `__SOURCE_URL__` with the public
   permalink to this directory at the full Git commit ID of the revision you use.
5. Use the model’s `theme` followed by [style.css](style.css) for Styling. Append the full
   [license](../anking-basic/LICENSE) inside a CSS block comment.

If you distribute changes, preserve the notices and license, date your modifications and
provide the corresponding source for your version under the same license.

## Study controls

- **Cloze** uses Anki’s native cloze fields. Fill **One by one** to reveal multiple blanks
  of the same number in sequence after flipping. Leave it blank to reveal everything.
  The field is an on/off switch here. It does not select individual cloze numbers.
- **Overlapping** takes the visible counts before and after the active cloze, then a flag
  that keeps markers for hidden terms. For example, `1 1 true` gives one neighbor on
  each side. It uses the ordinal attributes on active and inactive clozes from Anki.
  Leave it blank for standard cloze review.
- **Image occlusion** uses the Image and I0 fields. Supply an image and list rectangles
  as percentages in the order left, top, width, height. Separate rectangles with a
  semicolon. For example, `5,10,25,12; 65,70,20,15` creates two masks. The upper left
  corner is the origin. Use up to 100 masks. On the answer, open a numbered mask,
  reveal the next one, or reveal all. This edition uses explicit percentages and
  has no dependency on the original drawing add-on or its stored data format.
