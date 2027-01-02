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

export type ModelPart =
  | FileConversionPart
  | {
      type: 'document';
      source: { type: 'base64'; media_type: 'application/pdf'; data: string };
    };

export interface ModelTurn {
  role: 'user' | 'assistant';
  content: string | ModelPart[];
}

export interface TextTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ModelTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ModelToolCall {
  name: string;
  input: unknown;
}

export interface ChatTurnRequest {
  systemPrompt: string;
  turns: ModelTurn[];
  maxTokens: number;
  requiredTools?: ModelTool[];
  onText?: (text: string) => void;
}

export interface ChatTurnReply extends CardModelReply {
  toolCalls: ModelToolCall[];
}

export interface TagSuggestionRequest {
  systemPrompt: string;
  prompt: string;
  maxTokens: number;
}

export interface NoteTypeRequest {
  systemPrompt: string;
  turns: TextTurn[];
  maxTokens: number;
}

export interface PhotoRequest {
  image: PageImage;
  prompt: string;
  maxTokens: number;
}

export interface CardModelProvider {
  readonly id: CardModelProviderId;
  readonly cardModel: string;
  readonly cardInstructions?: string;
  writeChunkCards(request: ChunkCardsRequest): Promise<CardModelReply>;
  readPdfPage(request: PdfPageRequest): Promise<CardModelReply>;
  convertFile(request: FileConversionRequest): Promise<CardModelReply>;
  chatTurn(request: ChatTurnRequest): Promise<ChatTurnReply>;
  suggestTags(request: TagSuggestionRequest): Promise<CardModelReply>;
  designNoteType(request: NoteTypeRequest): Promise<CardModelReply>;
  readPhoto(request: PhotoRequest): Promise<CardModelReply>;
  isTransientError(error: unknown): boolean;
}
