// These MIT-licensed layouts have been adapted for offline use in the gallery.
// Keep notices inside the note type so they also travel with exported decks.
const sources = {
  prettify: {
    url: 'https://github.com/pranavdeshai/anki-prettify/tree/68774237b5abe588e191c442c1aeccc1c65129d6',
    copyright: 'Copyright (c) 2022 Deshai Pranav (@pranavdeshai)',
  },
  ankiForge: {
    url: 'https://github.com/lxhsoluto-star/anki-card-styles/tree/a01ba566cd5dae7150cabcfcfbfdac4764917417',
    copyright: 'Copyright (c) 2026 AnkiForge',
  },
  sweetMeh: {
    url: 'https://github.com/SweetMeh/Anki-Card-Templates/tree/8b694332d643ab2888ccfe5d849a87ec01b66dd4',
    copyright: 'Copyright (c) 2023 SweetMeh',
  },
  pqrac: {
    url: 'https://github.com/Zacharia2/anki-math-pqrac-template/tree/38a20e620568e32d3713deb5e09fca1d183f34ec',
    copyright: 'Copyright (c) 2026 TINGSHU',
  },
  programming: {
    url: 'https://github.com/badlydrawnrob/anki/tree/0a712aadd121d4a0ded7b8cf6dd42c0104abd49c',
    copyright: '© Copyright 2024 Rob McDonald',
  },
  quiz: {
    url: 'https://github.com/anki-boi/True-Anki-MCQ-Note-Template/tree/00e73dfa89d21fab231315fe8cd9cdd344bd10f9',
    copyright: 'Copyright (c) 2025 anki-boi',
  },
  frenchDelights: {
    url: 'https://github.com/ShoroukAziz/French-Delights-for-Anki/tree/533d8408e26afcb4efe004faac3500fac0251b2d',
    copyright: 'Copyright (c) 2020 Shorouk Abdelaziz',
  },
  jpMiningNote: {
    url: 'https://github.com/Aquafina-water-bottle/jp-mining-note/tree/ed40cc1d447a7c3bd216fb7efcccd79845e75c3a',
    copyright: 'Copyright (c) 2022-2023 Austin S.',
  },
} as const;

function licensedStyles(source: keyof typeof sources, styles: string) {
  const { url, copyright } = sources[source];
  return `${styles}

/*
Adapted for 2anki from ${url}
MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/`;
}

export interface CommunityLayout {
  id: number;
  slug: string;
  name: string;
  description: string;
  tags: string[];
  source?: { url: string; license: string };
  // Anki uses field order for the sort field. The first example is the prompt.
  previewData: Record<string, string>;
  front: string;
  back: string;
  css: string;
}

export const mitLayouts: readonly CommunityLayout[] = [
  {
    id: 1000000000020,
    slug: 'prettify-nord',
    name: 'Prettify Nord',
    description:
      'Group questions by topic and separate the answer with a divider.',
    tags: ['basic', 'science'],
    previewData: {
      Front: 'Why does the sky look blue?',
      Back: 'Air scatters short blue wavelengths more than longer red ones.',
      Topic: 'Atmospheric optics',
      Label: 'Physics',
    },
    front: `<div class="prettify-flashcard">
  {{#Topic}}<div class="prettify-deck">{{Topic}}</div>{{/Topic}}
  <div class="prettify-field">{{Front}}</div>
  {{#Label}}<div class="prettify-tags">{{Label}}</div>{{/Label}}
</div>`,
    back: `<div class="prettify-flashcard">
  <div class="prettify-field">{{Front}}</div>
  <hr class="prettify-divider" id="answer">
  <div class="prettify-field">{{Back}}</div>
</div>`,
    css: licensedStyles(
      'prettify',
      `.card { font: 19px/1.45 system-ui, sans-serif; color: #434c5e; background: #e5ebf4; text-align: left; padding: 1em; }
.prettify-flashcard { width: 100%; max-width: 40em; margin: 0 auto; box-sizing: border-box; padding: 1em 1.2em; background: white; border-radius: .5em; box-shadow: 0 4px 6px #b8c2d740; }
.prettify-deck { font-size: .72em; color: #486783; margin-bottom: .85em; }
.prettify-field { overflow-wrap: anywhere; }
.prettify-divider { border: 0; border-top: 1px solid #d8dee9; margin: .7em 0; }
.prettify-tags { display: inline-block; font-size: .65em; padding: .2em .65em; border-radius: .45em; border: 1px solid #d8dee9; margin-top: 1em; }
.card.nightMode, .card.night_mode { color: #e7e9f0; background: #242933; }
.nightMode .prettify-flashcard, .night_mode .prettify-flashcard { background: #2e3440; box-shadow: none; }
.nightMode .prettify-deck, .night_mode .prettify-deck { color: #88c0d0; }`
    ),
  },
  {
    id: 1000000000021,
    slug: 'highlighter',
    name: 'AnkiForge Highlighter',
    description:
      'A yellow marker picks out the missing word. Add a note and source on the back.',
    tags: ['cloze', 'language'],
    previewData: {
      Text: '“To remember” in Spanish is {{c1::recordar}}.',
      Extra: 'Recuerdo tu nombre.',
      Source: 'Spanish verbs',
    },
    front: `<div class="af"><div class="af-text">{{cloze:Text}}</div></div>`,
    back: `<div class="af"><div class="af-text">{{cloze:Text}}</div>
{{#Extra}}<div class="af-extra">{{Extra}}</div>{{/Extra}}
{{#Source}}<div class="af-src">{{Source}}</div>{{/Source}}
</div>`,
    css: licensedStyles(
      'ankiForge',
      `.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 19px;
  line-height: 1.55;
  color: #23252c;
  background: #eef1f6;
  text-align: left;
  margin: 0;
  padding: 24px 14px;
}
.af { width: 100%; max-width: 640px; box-sizing: border-box; margin: 0 auto; background: #ffffff; border-radius: 14px; padding: 16px 18px; border: 1px solid #e5e5e6; }
.af-text { font-size: 1.05em; }
.af-a { margin-top: 2px; }
.af hr#answer, .card hr#answer { border: 0; border-top: 1px solid #e5e5e6; margin: 12px 0; }
.cloze { font-weight: 700; color: #23252c; background: linear-gradient(#fff06a, #fff06a) 0 88% / 100% 62% no-repeat; padding: 0 2px; border-radius: 2px; }
.af-extra { margin-top: 10px; padding: 8px 12px; border-left: 3px solid #c8bd5b; background: #f4f4f4; border-radius: 0 8px 8px 0; font-size: 0.8em; color: #575963; text-align: left; }
.af-extra ul { margin: 4px 0; padding-left: 20px; }
.af-src { margin-top: 14px; font-size: 12px; color: #575963; }
.nightMode.card, .night_mode.card { background: #15171c; color: #eceef3; }
.nightMode .af, .night_mode .af { background: #22252d; border-color: #3e4149; }
.nightMode hr#answer, .night_mode hr#answer { border-top-color: #3e4149; }
.nightMode .cloze, .night_mode .cloze { font-weight: 700; color: #eceef3; background: linear-gradient(#8a7d12, #8a7d12) 0 88% / 100% 62% no-repeat; padding: 0 2px; border-radius: 2px; }
.nightMode .af-extra, .night_mode .af-extra { background: #2e3139; color: #979aa0; }`
    ),
  },
  {
    id: 1000000000022,
    slug: 'sweetmeh-purple',
    name: 'SweetMeh Purple',
    description:
      'Open a hint before you flip. Keep the source and extra details with the answer.',
    tags: ['basic', 'medical'],
    previewData: {
      Front: 'Which bone protects the knee joint?',
      Back: 'The patella, or kneecap.',
      Tip: 'Its name means “little dish” in Latin.',
      Extra: 'It sits in the quadriceps tendon.',
      Source: 'Anatomy',
    },
    front: `<div class="card-container">
  {{#Source}}<div class="tags">{{Source}}</div>{{/Source}}
  <div class="front-card">{{Front}}</div>
  {{#Tip}}<details class="common-card"><summary>Hint</summary>{{Tip}}</details>{{/Tip}}
</div>`,
    back: `<div class="card-container">
  <div id="answer" class="front-card">{{Back}}</div>
  {{#Extra}}<div class="common-card">{{Extra}}</div>{{/Extra}}
  {{#Source}}<div class="tags">{{Source}}</div>{{/Source}}
</div>`,
    css: licensedStyles(
      'sweetMeh',
      `.card { background: #0a0a17; color: #fafdfd; font: 18px/1.4 system-ui, sans-serif; text-align: left; padding: 1em; }
.card-container { margin: auto; width: 100%; max-width: 34em; }
.tags { display: inline-block; color: #efeaff; background: #6440c6; padding: 4px 10px; font-size: 12px; letter-spacing: .06em; text-transform: uppercase; border-radius: 6px; font-weight: 700; }
.front-card, .common-card { box-sizing: border-box; padding: 14px 16px; border-radius: 8px; background: #1b1b32; margin: 10px 0; }
.front-card { font-weight: 600; font-size: 1.1em; }
.common-card { font-size: .88em; }
summary { color: #c4adff; cursor: pointer; font-weight: 600; }
details[open] summary { margin-bottom: .5em; }`
    ),
  },
  {
    id: 1000000000023,
    slug: 'pqrac-math',
    name: 'PQRAC Math',
    description:
      'Recall the result of an equation with the assumptions and constraints in view.',
    tags: ['basic', 'math', 'science'],
    previewData: {
      Question: 'a² + b²',
      Relation: '=',
      Answer: 'c²',
      Premise: 'Right triangle',
      Constraint: 'c is the hypotenuse.',
    },
    front: `<div class="card-container">
  {{#Premise}}<div class="premise">{{Premise}}</div>{{/Premise}}
  <div class="main-row">{{Question}} <span class="relation">{{Relation}}</span> <span class="missing">…</span></div>
  {{#Constraint}}<div class="condition">{{Constraint}}</div>{{/Constraint}}
</div>`,
    back: `<div class="card-container">
  {{#Premise}}<div class="premise">{{Premise}}</div>{{/Premise}}
  <div class="main-row">{{Question}} <span class="relation">{{Relation}}</span> <span id="answer">{{Answer}}</span></div>
  {{#Constraint}}<div class="condition">{{Constraint}}</div>{{/Constraint}}
</div>`,
    css: licensedStyles(
      'pqrac',
      `.card { font: 18px/1.4 system-ui, sans-serif; color: #132947; background: #f8fbff; text-align: center; padding: 1em; }
.card-container { width: 100%; max-width: 38em; margin: auto; }
.main-row { font-family: "Cambria Math", Georgia, serif; font-size: clamp(24px, 7vw, 36px); margin: .5em 0; overflow-wrap: anywhere; }
.relation { color: #3572c0; }
.missing, #answer { padding: 0 .4em; border: 1px dashed #7a94b3; border-radius: .2em; }
#answer { border: 1px solid #077267; color: #077267; }
.premise, .condition { font-size: .82em; }
.condition { padding-top: .65em; border-top: 1px solid #c4cfdf; }
.card.night_mode, .card.nightMode { background: #102033; color: #f0f6ff; }
.nightMode #answer, .night_mode #answer, .nightMode .relation, .night_mode .relation { color: #98dded; }`
    ),
  },
  {
    id: 1000000000024,
    slug: 'missing-code',
    name: 'Programming Flashcards (Missing Code)',
    description: 'Fill the gap in a code snippet, then check the explanation.',
    tags: ['cloze', 'code'],
    previewData: {
      Code: 'names.{{c1::map}}(name =&gt; name.length)',
      Title: 'JavaScript arrays',
      Hint: 'Return an array of lengths.',
      Explanation: 'map returns one result per item.',
    },
    front: `<section class="gl-Card">
  {{#Title}}<header>{{Title}}</header>{{/Title}}
  <pre class="gl-CodeBlock"><code>{{cloze:Code}}</code></pre>
  {{#Hint}}<small>{{Hint}}</small>{{/Hint}}
</section>`,
    back: `<section class="gl-Card">
  {{#Title}}<header>{{Title}}</header>{{/Title}}
  <pre class="gl-CodeBlock"><code>{{cloze:Code}}</code></pre>
  {{#Explanation}}<small>{{Explanation}}</small>{{/Explanation}}
</section>`,
    css: licensedStyles(
      'programming',
      `.card { background: #132337; color: #f5f9fe; font: 18px/1.5 system-ui, sans-serif; text-align: left; padding: 1em; }
.gl-Card { margin: auto; max-width: 36em; width: 100%; }
header { color: #b2dbff; font-weight: 600; }
.gl-CodeBlock { margin: .8em 0; white-space: pre-wrap; overflow-wrap: anywhere; padding: 14px; border-radius: 8px; background: #091726; }
.gl-CodeBlock code { font: 16px/1.5 ui-monospace, Menlo, monospace; }
.cloze { color: #7defc7; font-weight: 700; }
small { color: #cadaee; }`
    ),
  },
  {
    id: 1000000000025,
    slug: 'library',
    name: 'AnkiForge Library',
    description:
      'A warm paper background and serif type for short questions and quotations.',
    tags: ['basic', 'literature'],
    previewData: {
      Front: 'Who wrote Pride and Prejudice?',
      Back: 'Jane Austen. It was published in 1813.',
    },
    front: `<div class="af"><div class="af-text">{{Front}}</div></div>`,
    back: `<div class="af"><div class="af-text">{{Front}}</div>
<hr id="answer">
<div class="af-text af-a">{{Back}}</div>
</div>`,
    css: licensedStyles(
      'ankiForge',
      `.card {
  font-family: Charter, "Iowan Old Style", Georgia, Cambria, "Times New Roman", serif;
  font-size: 22px;
  line-height: 1.55;
  color: #2b2118;
  background: #f3ece0;
  text-align: center;
  margin: 0;
  padding: 24px 14px;
}
.af { width: 100%; max-width: 640px; box-sizing: border-box; margin: 0 auto; background: #fffaf1; border-radius: 4px; padding: 16px 18px; border: 1px solid #e6e0d7; }
.af-text { font-size: 1.05em; }
.af-a { margin-top: 2px; }
.af hr#answer, .card hr#answer { border: 0; border-top: 1px solid #e6e0d7; margin: 12px 0; }
.nightMode.card, .night_mode.card { background: #191512; color: #efe6d8; }
.nightMode .af, .night_mode .af { background: #241e19; border-color: #403a34; }
.nightMode hr#answer, .night_mode hr#answer { border-top-color: #403a34; }`
    ),
  },
  {
    id: 1000000000026,
    slug: 'mcq-review',
    name: 'True Anki MCQ (Self-check)',
    description:
      'Choose an answer in your head, then flip to check your reasoning. Options stay in order.',
    tags: ['basic', 'multiple-choice', 'quiz'],
    previewData: {
      Question: 'Which planet has the shortest year?',
      ChoiceA: 'Mercury',
      ChoiceB: 'Venus',
      ChoiceC: 'Mars',
      ChoiceD: '',
      Answer: 'A. Mercury',
      Explanation: 'It orbits the Sun in about 88 Earth days.',
    },
    front: `<div class="card-content">
  <div class="question">{{Question}}</div>
  <ol id="choices" type="A">
    <li>{{ChoiceA}}</li>
    <li>{{ChoiceB}}</li>
    {{#ChoiceC}}<li>{{ChoiceC}}</li>{{/ChoiceC}}
    {{#ChoiceD}}<li>{{ChoiceD}}</li>{{/ChoiceD}}
  </ol>
</div>`,
    back: `<div class="card-content">
  <div class="question">{{Question}}</div>
  <div id="answer">{{Answer}}</div>
  {{#Explanation}}<div id="explanation">{{Explanation}}</div>{{/Explanation}}
</div>`,
    css: licensedStyles(
      'quiz',
      `.card { color: #24354a; background: #eff7f6; font: 18px/1.35 system-ui, sans-serif; text-align: left; padding: 1em; }
.card-content { margin: auto; max-width: 34em; width: 100%; }
.question { font-size: 1.06em; font-weight: 600; }
#choices { margin: .55em 0 0; padding: 0; list-style-position: inside; }
#choices li { margin-top: .3em; padding: .3em .8em; border-radius: 7px; color: #24483f; background: #fff; font-size: .92em; }
#choices li::marker { color: #146756; font-weight: 700; }
#answer { color: #12604c; font-weight: bold; margin: .65em 0; }
#explanation { padding-top: .65em; border-top: 1px solid #acc3bc; font-size: .92em; }
.card.nightMode, .card.night_mode { color: #f3f9ff; background: #122827; }
.nightMode #answer, .night_mode #answer { color: #8de4c1; }`
    ),
  },
  {
    id: 1000000000027,
    slug: 'french-delights',
    name: 'French Delights (Recall)',
    description:
      'Recall a French word from its translation, then see it in a sentence.',
    tags: ['basic', 'language', 'french', 'pastel', 'vocabulary'],
    previewData: {
      Translation: 'a butterfly',
      French: 'un papillon',
      Type: 'Noun',
      Example: 'Un papillon se pose sur une fleur.',
    },
    front: `<div class="frontCard">
  {{#Type}}<span class="type">{{Type}}</span>{{/Type}}
  <div class="prompt">How do you say this in French?</div>
  <div class="translation">{{Translation}}</div>
</div>`,
    back: `<div class="frontCard">
  <div class="prompt">{{Translation}}</div>
  <div id="answer" class="translation" lang="fr">{{French}}</div>
  {{#Example}}<div class="example" lang="fr">{{Example}}</div>{{/Example}}
</div>`,
    css: licensedStyles(
      'frenchDelights',
      `.card { padding: 1em; font: 18px/1.45 system-ui, sans-serif; color: #372940; background: linear-gradient(76deg, #efb6b7, #aec9e7); text-align: center; }
.frontCard { box-sizing: border-box; width: 100%; max-width: 30em; margin: auto; padding: 1.15em; border-radius: 15px; background: #fff; box-shadow: 0 4px 14px #44294e12; }
.type { display: inline-block; border-radius: 1em; padding: .28em .9em; background: #ffe1de; color: #903e4e; font-weight: 600; font-size: .72em; margin-bottom: .8em; }
.prompt { font-size: .83em; color: #6b536d; }
.translation { font: bold 1.65em/1.2 Georgia, serif; margin-top: .25em; overflow-wrap: anywhere; }
.example { margin-top: .65em; font-size: .92em; }
.card.nightMode, .card.night_mode { background: linear-gradient(76deg, #4a273e, #293b5b); color: #fff8fb; }
.nightMode .frontCard, .night_mode .frontCard { background: #282437; }
.nightMode .prompt, .night_mode .prompt { color: #d9c3df; }`
    ),
  },
  {
    id: 1000000000028,
    slug: 'prettify-dracula',
    name: 'Prettify Dracula (Cloze)',
    description:
      'Fill in the blank on a dark card. Add examples to the answer.',
    tags: ['cloze', 'night-mode', 'dracula'],
    previewData: {
      Text: 'A {{c1::palindrome}} reads the same forward and backward.',
      Extra: 'Examples include level, radar and civic.',
      Topic: 'Wordplay',
    },
    front: `<div class="prettify-flashcard">
  {{#Topic}}<div class="prettify-tag">{{Topic}}</div>{{/Topic}}
  <div class="prettify-field">{{cloze:Text}}</div>
</div>`,
    back: `<div class="prettify-flashcard">
  <div class="prettify-field">{{cloze:Text}}</div>
  {{#Extra}}<hr id="answer"><div class="prettify-extra">{{Extra}}</div>{{/Extra}}
</div>`,
    css: licensedStyles(
      'prettify',
      `.card { font: 19px/1.45 system-ui, sans-serif; text-align: left; color: #f8f8f2; background: #1d1f27; padding: 1em; }
.prettify-flashcard { margin: auto; padding: 1em 1.2em; width: 100%; max-width: 40em; box-sizing: border-box; background: #282a36; border: 1px solid #44475a; border-radius: .5em; overflow-wrap: anywhere; }
.prettify-tag { display: inline-block; font-size: .7em; color: #282a36; background: #bd93f9; border-radius: .45em; padding: .2em .7em; margin-bottom: .9em; }
.cloze { color: #8be9fd; font-weight: bold; }
.prettify-field b { color: #ff79c6; }
.prettify-field i { color: #f1fa8c; }
hr#answer { border: 0; border-top: 1px solid #6272a4; margin: .7em 0; }
.prettify-extra { font-size: .85em; color: #e2dcf0; }`
    ),
  },
  {
    id: 1000000000029,
    slug: 'jp-mining-sentence',
    name: 'JP Mining Note (Sentence)',
    description:
      'Read a Japanese sentence, then check the highlighted word’s reading and meaning.',
    tags: ['basic', 'language', 'japanese', 'vocabulary', 'sentence'],
    previewData: {
      Sentence: '今日は<b>晴れ</b>です。',
      Word: '晴れ',
      WordReading: 'はれ',
      Definition: 'Clear weather',
      Translation: 'It’s sunny today.',
    },
    front: `<div class="expression-box" lang="ja">
  <div class="expression--sentence highlight-bold">{{Sentence}}</div>
</div>`,
    back: `<div class="expression-box">
  <div class="expression--word" id="answer" lang="ja"><ruby>{{Word}}{{#WordReading}}<rt>{{WordReading}}</rt>{{/WordReading}}</ruby></div>
  <div class="definition">{{Definition}}</div>
  <div class="highlight-bold" lang="ja">{{Sentence}}</div>
  {{#Translation}}<div class="translation">{{Translation}}</div>{{/Translation}}
</div>`,
    css: licensedStyles(
      'jpMiningNote',
      `.card { font: 18px/1.5 system-ui, sans-serif; text-align: center; color: #232635; background: #fff; padding: 1em; }
.expression-box { width: 100%; max-width: 36em; margin: auto; }
.expression--sentence { font-size: clamp(23px, 7vw, 36px); line-height: 1.8; }
.expression--word { font-size: 1.6em; line-height: 1.4; }
.highlight-bold b, rt { color: #4058cf; }
rt { font-weight: 500; }
.definition { margin: .3em 0 .65em; padding-bottom: .55em; border-bottom: 1px solid #dce1f2; }
.translation { font-size: .85em; color: #58617a; }
.card.nightMode, .card.night_mode { color: #f8f9ff; background: #20212b; }
.nightMode .highlight-bold b, .night_mode .highlight-bold b, .nightMode rt, .night_mode rt { color: #a0b7ff; }
.nightMode .translation, .night_mode .translation { color: #c7cfe3; }`
    ),
  },
];
