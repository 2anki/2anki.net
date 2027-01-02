export const OPENAI_CARD_INSTRUCTIONS = `
How to apply the rules above:
- q must make sense by itself months later, without the document. When a rule above says a heading, term or table entry is q, write it as a full question that names its subject: "Mitochondria" becomes "What is the function of mitochondria?", and "\\(k\\)" becomes "In Hooke's law, what does \\(k\\) stand for?". Never leave a bare term, symbol or heading as q.
- Three kinds of q keep the source's wording: a question the source already asks, a word in a vocabulary or translation list, and a cloze sentence.
- A document title, a section heading or an introduction only sets the topic. Use it to phrase the questions under it. Do not make a card that only says what the document, section or table contains.
- The rule that puts a list on one cloze card is for short items that together answer one question, such as the primary colours. Sentences that each state their own fact are not such a list, even when they are bullets: write one card per sentence.
- A cloze sentence must still name its subject once the answer is hidden.
- Test each fact once. Do not repeat it as both a question and a cloze card.
- Do not wrap q in heading tags.
- The user's additional instructions, the field mapping and the Card size directive override this section.
`.trim();
