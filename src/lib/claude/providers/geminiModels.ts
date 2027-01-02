import { ThinkingLevel } from '@google/genai';

// https://ai.google.dev/gemini-api/docs/models, read 2027-01-02: both ids are
// Stable. gemini-3.8-flash accepts thinking levels low to high, not minimal;
// gemini-3.5-flash-lite defaults to minimal.
export const GEMINI_CARD_MODEL = 'gemini-3.8-flash';
const GEMINI_TAGGING_MODEL = 'gemini-3.5-flash-lite';

export interface GeminiPath {
  model: string;
  thinkingLevel: ThinkingLevel;
}

// Low matches the Anthropic and OpenAI chunk paths, where a higher effort
// spent the card budget on thinking and cut answers off. Gemini bills
// thinking as output and counts it against maxOutputTokens.
const cardPath: GeminiPath = {
  model: GEMINI_CARD_MODEL,
  thinkingLevel: ThinkingLevel.LOW,
};

export const GEMINI_PATHS = {
  cards: cardPath,
  pdfPages: cardPath,
  fileConversion: cardPath,
  chat: cardPath,
  tagging: {
    model: GEMINI_TAGGING_MODEL,
    thinkingLevel: ThinkingLevel.MINIMAL,
  },
  noteType: cardPath,
  photo: cardPath,
} as const satisfies Record<string, GeminiPath>;
