import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';

import { generateDeckInfo } from '../lib/claude/ClaudeService';
import { generateDeckInfoFromPdfImages } from '../lib/claude/generateDeckInfoFromPdfImages';
import { convertImageToHTML } from '../infrastracture/adapters/fileConversion/convertImageToHTML';
import { PhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import { ChatUseCase } from '../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../usecases/chat/TagCardsUseCase';
import { AINoteTypeUseCase } from '../usecases/ai/AINoteTypeUseCase';
import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../data_layer/ConversationsRepository';

export const WIRE_HTML =
  '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>';

export interface MistralWireSurface {
  name: string;
  run: () => Promise<unknown>;
}

const unusedAnthropic = {} as Anthropic;

export function makePdfPageDir(prefix: string): string {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(baseDir, 'pdf-wire'));
  fs.writeFileSync(
    path.join(baseDir, 'pdf-wire', 'page-1.png'),
    Buffer.from('fake page bytes')
  );
  return baseDir;
}

export function mistralWireSurfaces(
  user: number,
  pdfBaseDir: () => string
): MistralWireSurface[] {
  return [
    {
      name: 'document conversion',
      run: () =>
        generateDeckInfo(
          WIRE_HTML,
          [],
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { userId: user, agreedAiProvider: 'mistral' }
        ),
    },
    {
      name: 'PDF page vision',
      run: () =>
        generateDeckInfoFromPdfImages(
          '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
          { mediaBaseDir: pdfBaseDir() },
          undefined,
          undefined,
          user,
          undefined,
          undefined,
          undefined,
          undefined,
          'mistral'
        ),
    },
    {
      name: 'file conversion',
      run: () =>
        convertImageToHTML(Buffer.from('fake image bytes').toString('base64'), {
          userId: user,
          agreedAiProvider: 'mistral',
          anonymousPassId: null,
        }),
    },
    {
      name: 'chat',
      run: () =>
        new ChatUseCase(
          new InMemoryChatMessagesRepository(),
          new InMemoryConversationsRepository(),
          unusedAnthropic
        ).execute({
          user: { owner: user },
          consentedProvider: 'mistral',
          content: 'Make cards about leaves',
          conversationHistory: [],
        }),
    },
    {
      name: 'chat tagging',
      run: () =>
        new TagCardsUseCase(unusedAnthropic).execute({
          cards: [{ front: 'What does a leaf make?', back: 'Sugar' }],
          userId: user,
          consentedProvider: 'mistral',
        }),
    },
    {
      name: 'AI note types',
      run: () =>
        new AINoteTypeUseCase().generate('A vocabulary card', user, 'mistral'),
    },
    {
      name: 'photo to deck',
      run: () =>
        new PhotoToFlashcardsUseCase().generateCards({
          imageBase64: Buffer.from('fake photo bytes').toString('base64'),
          mediaType: 'image/png',
          deckName: 'Photo',
          owner: String(user),
          consentedProvider: 'mistral',
          isPaying: true,
          imageDimensions: { width: 200, height: 200 },
        }),
    },
  ];
}
