import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../../data_layer', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../../data_layer/createAiCreditReaders', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../../../data_layer/createAnonymousPassCreditReaders', async () =>
  (
    await import('../../../test/fakes/aiBudgetEdge')
  ).fakeAnonymousPassCreditReadersModule()
);

vi.mock('../../../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../../../services/events/eventsSinkInstance', async () =>
  (await import('../../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import type Anthropic from '@anthropic-ai/sdk';

import { convertImageToHTML } from '../../../infrastracture/adapters/fileConversion/convertImageToHTML';
import { InMemoryChatMessagesRepository } from '../../../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../../../data_layer/ConversationsRepository';
import { resetAiBudgetEdge } from '../../../test/fakes/aiBudgetEdge';
import {
  storedAccountEmails,
  unconfirmedAccounts,
  storedAiProviderChoices,
} from '../../../test/fakes/aiProviderChoices';
import {
  fakeProviderCalls,
  onlyBuiltProviders,
  restoreBuiltProviders,
} from '../../../test/fakes/builtCardModelProviders';
import { AINoteTypeUseCase } from '../../../usecases/ai/AINoteTypeUseCase';
import { ChatUseCase } from '../../../usecases/chat/ChatUseCase';
import { TagCardsUseCase } from '../../../usecases/chat/TagCardsUseCase';
import { PhotoToFlashcardsUseCase } from '../../../usecases/imageOcclusion/PhotoToFlashcardsUseCase';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../../featureFlags/getFeatureFlag';
import { OPS_OWNER_EMAIL } from '../../ops/opsOwner';
import { reservedCreditsFor } from '../aiCredits/inflightReservations';
import { generateDeckInfo } from '../ClaudeService';
import { generateDeckInfoFromPdfImages } from '../generateDeckInfoFromPdfImages';
import { AiProviderUnavailableError } from './AiProviderUnavailableError';

const USER = 61;
const unusedAnthropic = {} as Anthropic;
const networkRequests: string[] = [];
let pdfBaseDir: string;

const photo = {
  imageBase64: Buffer.from('fake photo bytes').toString('base64'),
  mediaType: 'image/png' as const,
  deckName: 'Photo',
  owner: String(USER),
  consentedProvider: 'openai' as const,
  isPaying: true,
  imageDimensions: { width: 200, height: 200 },
};

const surfaces = [
  {
    name: 'document conversion',
    call: 'openai.writeChunkCards',
    run: () =>
      generateDeckInfo(
        '<h1>Leaves</h1><p>A leaf turns light, water and carbon dioxide into sugar.</p>',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { userId: USER, agreedAiProvider: 'openai' }
      ),
  },
  {
    name: 'PDF page vision',
    call: 'openai.readPdfPage',
    run: () =>
      generateDeckInfoFromPdfImages(
        '<html><body><img src="pdf-wire/page-1.png"/></body></html>',
        { mediaBaseDir: pdfBaseDir },
        undefined,
        undefined,
        USER,
        undefined,
        undefined,
        undefined,
        undefined,
        'openai'
      ),
  },
  {
    name: 'file conversion',
    call: 'openai.convertFile',
    run: () =>
      convertImageToHTML(photo.imageBase64, {
        userId: USER,
        agreedAiProvider: 'openai',
        anonymousPassId: null,
      }),
  },
  {
    name: 'chat',
    call: 'openai.chatTurn',
    run: () =>
      new ChatUseCase(
        new InMemoryChatMessagesRepository(),
        new InMemoryConversationsRepository(),
        unusedAnthropic
      ).execute({
        user: { owner: USER },
        consentedProvider: 'openai',
        content: 'Make cards about leaves',
        conversationHistory: [],
      }),
  },
  {
    name: 'chat tagging',
    call: 'openai.suggestTags',
    run: () =>
      new TagCardsUseCase(unusedAnthropic).execute({
        cards: [{ front: 'What does a leaf make?', back: 'Sugar' }],
        userId: USER,
        consentedProvider: 'openai',
      }),
  },
  {
    name: 'AI note types',
    call: 'openai.designNoteType',
    run: () =>
      new AINoteTypeUseCase().generate('A vocabulary card', USER, 'openai'),
  },
  {
    name: 'photo to deck',
    call: 'openai.readPhoto',
    run: () => new PhotoToFlashcardsUseCase().generateCards(photo),
  },
];

describe('an account that stored a built provider while its flag is off', () => {
  beforeAll(() => {
    pdfBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-ops-owner-'));
    fs.mkdirSync(path.join(pdfBaseDir, 'pdf-wire'));
    fs.writeFileSync(
      path.join(pdfBaseDir, 'pdf-wire', 'page-1.png'),
      Buffer.from('fake page bytes')
    );
  });

  beforeEach(() => {
    resetAiBudgetEdge();
    networkRequests.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request) => {
        networkRequests.push(
          input instanceof Request ? input.url : String(input)
        );
        return Promise.resolve(new Response('{}', { status: 500 }));
      })
    );
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test-ops-owner');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test');
    __setFeatureFlagDependencies({
      repository: {
        getAll: () => Promise.resolve([]),
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(null),
      },
    });
    onlyBuiltProviders('anthropic', 'openai');
    storedAiProviderChoices.set(USER, 'openai');
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    restoreBuiltProviders();
    __resetFeatureFlagModuleForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    fs.rmSync(pdfBaseDir, { recursive: true, force: true });
  });

  it.each(surfaces)(
    '$name of the ops owner goes to that provider and never to Anthropic',
    async ({ run, call }) => {
      storedAccountEmails.set(USER, OPS_OWNER_EMAIL);

      await Promise.allSettled([run()]);

      expect([...new Set(fakeProviderCalls)]).toEqual([call]);
      expect(networkRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
    }
  );

  it.each(surfaces)(
    '$name of the unconfirmed ops owner address is refused before any provider is called',
    async ({ run }) => {
      storedAccountEmails.set(USER, OPS_OWNER_EMAIL);
      unconfirmedAccounts.add(USER);

      await expect(run()).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(fakeProviderCalls).toEqual([]);
      expect(networkRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
    }
  );

  it.each(surfaces)(
    '$name of any other account is refused before any provider is called',
    async ({ run }) => {
      storedAccountEmails.set(USER, 'learner@example.com');

      await expect(run()).rejects.toBeInstanceOf(AiProviderUnavailableError);

      expect(fakeProviderCalls).toEqual([]);
      expect(networkRequests).toEqual([]);
      expect(reservedCreditsFor(USER)).toBe(0);
    }
  );
});
