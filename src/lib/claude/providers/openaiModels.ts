export const OPENAI_CARD_MODEL = 'gpt-6.2-sol';

export const OPENAI_MODELS = {
  cards: OPENAI_CARD_MODEL,
  pdfPages: OPENAI_CARD_MODEL,
  fileConversion: OPENAI_CARD_MODEL,
  chat: OPENAI_CARD_MODEL,
  tagging: 'gpt-6-luna',
  noteType: OPENAI_CARD_MODEL,
  photo: OPENAI_CARD_MODEL,
} as const;

// gpt-6.2-sol rejects effort 'none'. Low matches the Anthropic chunk path,
// where a higher effort spent the card budget on thinking and cut answers off.
export const OPENAI_REASONING_EFFORT = 'low';
