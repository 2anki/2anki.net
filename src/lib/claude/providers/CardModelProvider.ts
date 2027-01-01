import type { VisionMediaType } from '../countVisionTokens';
import type { ClaudeUsage } from '../pricing';

export const CARD_MODEL_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'gemini',
  'mistral',
] as const;

export type CardModelProviderId = (typeof CARD_MODEL_PROVIDER_IDS)[number];

export type CardModelStop = 'end' | 'max_tokens' | 'refusal';

export interface CardModelReply {
  text: string;
  stop: CardModelStop;
  providerStopReason: string | null;
  model: string | undefined;
  usage: ClaudeUsage | null;
}

export interface ChunkCardsRequest {
  systemPrompt: string;
  documentPart: string;
  jobPart: string;
  maxTokens: number;
  onText: () => void;
}

export interface PageImage {
  data: string;
  mediaType: VisionMediaType;
}

export interface PdfPageRequest {
  image: PageImage;
  prompt: string;
  maxTokens: number;
}

export type FileConversionPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      source: { type: 'base64'; media_type: VisionMediaType; data: string };
    };

export interface FileConversionRequest {
  systemPrompt: string;
  parts: FileConversionPart[];
  maxTokens: number;
}

export interface CardModelProvider {
  readonly id: CardModelProviderId;
  readonly conversionModel: string;
  writeChunkCards(request: ChunkCardsRequest): Promise<CardModelReply>;
  readPdfPage(request: PdfPageRequest): Promise<CardModelReply>;
  convertFile(request: FileConversionRequest): Promise<CardModelReply>;
  isTransientError(error: unknown): boolean;
}
