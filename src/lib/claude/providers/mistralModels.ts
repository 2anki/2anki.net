export const MISTRAL_CARD_MODEL = 'mistral-large-4-0';

const MISTRAL_TAGGING_MODEL = 'mistral-small-2603';

export const MISTRAL_MODELS = {
  cards: MISTRAL_CARD_MODEL,
  pdfPages: MISTRAL_CARD_MODEL,
  fileConversion: MISTRAL_CARD_MODEL,
  chat: MISTRAL_CARD_MODEL,
  tagging: MISTRAL_TAGGING_MODEL,
  noteType: MISTRAL_CARD_MODEL,
  photo: MISTRAL_CARD_MODEL,
} as const;

// https://docs.mistral.ai/capabilities/reasoning/: Mistral Large 4 always
// reasons and accepts only low, medium and high (it defaults to high), so low
// is its floor and matches the Anthropic chunk path. Small 4 at none skips the
// thinking, which a list of tags does not need.
export const MISTRAL_CARD_REASONING_EFFORT = 'low';
export const MISTRAL_TAGGING_REASONING_EFFORT = 'none';
