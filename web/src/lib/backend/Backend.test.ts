import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobsId } from '@server/data_layer/public/Jobs';
import * as api from './api';
import {
  Backend,
  RecoveryStorageBusyError,
  RecoveryUnavailableError,
} from './Backend';
import { UserNotice } from '../errors/UserNotice';
import {
  heldFileStoreOnThisDevice,
  memoryRecords,
  setHeldFileRecordsForTests,
  type RecordStore,
} from '../upload/heldFile';
import { SignOutFailedError } from '../errors/SignOutFailedError';
import { SignOutEverywhereFailedError } from '../errors/SignOutEverywhereFailedError';
import {
  getPendingUploadStore,
  resetPendingUploadStoreForTests,
} from '../upload/pendingUpload';
import {
  getLastDeckStore,
  resetLastDeckStoreForTests,
} from '../upload/lastDeck';

// Mock the api module
vi.mock('./api', () => ({
  del: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  redirectToLogin: vi.fn(),
}));

// Helper function to create a mock Response
const createMockResponse = (
  status: number,
  ok: boolean,
  statusText = '',
  jsonData?: any
): Response => {
  const response = {
    ok,
    status,
    statusText,
    headers: new Headers(),
    redirected: false,
    type: 'basic' as ResponseType,
    url: '',
    body: null,
    bodyUsed: false,
    clone: vi.fn(),
    arrayBuffer: vi.fn(),
    blob: vi.fn(),
    formData: vi.fn(),
    json: vi.fn().mockResolvedValue(jsonData || {}),
    text: vi.fn(),
  } as unknown as Response;

  if (jsonData && status === 409) {
    (response as any).json = vi.fn().mockResolvedValue(jsonData);
  }

  return response;
};

describe('Backend', () => {
  let backend: Backend;

  beforeEach(() => {
    backend = new Backend();
    vi.clearAllMocks();
  });

  describe('deleteJob', () => {
    it('should handle successful job deletion', async () => {
      const mockResponse = createMockResponse(200, true);
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteJob(123 as JobsId)).resolves.toBeUndefined();
      expect(api.del).toHaveBeenCalledWith('/api/upload/jobs/123');
    });

    it('should handle 409 Conflict with custom message', async () => {
      const mockResponse = createMockResponse(409, false, 'Conflict', {
        message: 'Job is currently running and cannot be deleted',
      });
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteJob(123 as JobsId)).rejects.toThrow(
        'Job is currently running and cannot be deleted'
      );
    });

    it('should handle 409 Conflict with default message', async () => {
      const mockResponse = createMockResponse(409, false, 'Conflict');
      (mockResponse as any).json = vi
        .fn()
        .mockRejectedValue(new Error('Invalid JSON'));
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteJob(123 as JobsId)).rejects.toThrow(
        'Cannot delete job while it is in progress'
      );
    });

    it('should handle other HTTP errors', async () => {
      const mockResponse = createMockResponse(
        500,
        false,
        'Internal Server Error'
      );
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteJob(123 as JobsId)).rejects.toThrow(
        'Failed to delete job: 500 Internal Server Error'
      );
    });

    it('should handle null response', async () => {
      vi.mocked(api.del).mockResolvedValue(null);

      await expect(backend.deleteJob(123 as JobsId)).resolves.toBeUndefined();
    });
  });

  describe('deleteUpload', () => {
    it('resolves when the server deletes the upload', async () => {
      vi.mocked(api.del).mockResolvedValue(createMockResponse(200, true));

      await expect(backend.deleteUpload('deck.apkg')).resolves.toBeUndefined();
      expect(api.del).toHaveBeenCalledWith('/api/upload/mine/deck.apkg');
    });

    it.each([[401], [404], [500]])(
      'rejects with the status when the server answers %i',
      async (status: number) => {
        vi.mocked(api.del).mockResolvedValue(
          createMockResponse(status, false, 'Failed')
        );

        await expect(backend.deleteUpload('deck.apkg')).rejects.toMatchObject({
          status,
          method: 'DELETE',
        });
      }
    );

    it('resolves when the request was redirected', async () => {
      vi.mocked(api.del).mockResolvedValue(null);

      await expect(backend.deleteUpload('deck.apkg')).resolves.toBeUndefined();
    });
  });

  describe.each([
    ['deleteDropboxUpload', () => backend.deleteDropboxUpload(3)],
    ['deleteGoogleDriveUpload', () => backend.deleteGoogleDriveUpload('abc')],
  ])('%s', (_name: string, deleteConnectorUpload: () => Promise<void>) => {
    it('resolves when the server deletes the upload', async () => {
      vi.mocked(api.del).mockResolvedValue(createMockResponse(200, true));

      await expect(deleteConnectorUpload()).resolves.toBeUndefined();
    });

    it.each([[401], [404], [500]])(
      'rejects with the status when the server answers %i',
      async (status: number) => {
        vi.mocked(api.del).mockResolvedValue(
          createMockResponse(status, false, 'Failed')
        );

        await expect(deleteConnectorUpload()).rejects.toMatchObject({
          status,
          method: 'DELETE',
        });
      }
    );

    it('rejects without a status when the request was redirected', async () => {
      vi.mocked(api.del).mockResolvedValue(null);

      await expect(deleteConnectorUpload()).rejects.not.toHaveProperty(
        'status'
      );
    });
  });

  describe('search', () => {
    beforeEach(() => {
      vi.mocked(api.get).mockResolvedValue(
        createMockResponse(200, true, '', { results: [] })
      );
    });

    it('drops entries with empty titles and exposes parent on the rest', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(200, true, '', {
          results: [
            {
              id: 'page-named',
              object: 'page',
              url: 'https://www.notion.so/page-named',
              parent: { type: 'page_id', page_id: 'parent-1' },
              properties: {
                title: {
                  id: 'title',
                  type: 'title',
                  title: [{ plain_text: 'Real page' }],
                },
              },
            },
            {
              id: 'page-untitled',
              object: 'page',
              url: 'https://www.notion.so/page-untitled',
              parent: { type: 'page_id', page_id: 'parent-1' },
              properties: {
                title: { id: 'title', type: 'title', title: [] },
              },
            },
            {
              id: 'db-row',
              object: 'page',
              url: 'https://www.notion.so/db-row',
              parent: { type: 'database_id', database_id: 'db-1' },
              properties: {
                Name: {
                  id: 'name',
                  type: 'title',
                  title: [{ plain_text: 'Card 1' }],
                },
              },
            },
          ],
        })
      );

      const results = await backend.search('anything');

      expect(results.map((r) => r.id)).toEqual(['page-named', 'db-row']);
      expect(results[0].parent).toEqual({ type: 'page_id' });
      expect(results[1].parent).toEqual({ type: 'database_id' });
    });

    it('answers a dead Notion connection as a notice without bouncing to login', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(401, false, 'Unauthorized', {
          code: 'notion_unauthorized',
          message:
            'Your Notion connection expired. Reconnect Notion and try again.',
        })
      );

      const error = await backend.search('biology').catch((e) => e);

      expect(error).toBeInstanceOf(UserNotice);
      expect(error.code).toBe('notion_unauthorized');
      expect(api.redirectToLogin).not.toHaveBeenCalled();
    });

    it('tags an expired-session 401 as a client fault and bounces to login', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(401, false, 'Unauthorized', {
          message: 'Authentication required',
        })
      );

      const error = await backend.search('biology').catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('Authentication required');
      expect(error.status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalled();
    });

    it('tags a server failure with its status without redirecting', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(500, false, 'Internal Server Error', {
          message: 'Search blew up',
        })
      );

      const error = await backend.search('biology').catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error.status).toBe(500);
      expect(api.redirectToLogin).not.toHaveBeenCalled();
    });
  });

  describe('searchTopLevelPages', () => {
    beforeEach(() => {
      vi.mocked(api.get).mockResolvedValue(
        createMockResponse(200, true, '', [])
      );
    });

    it('answers a dead Notion connection as a notice without bouncing to login', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(401, false, 'Unauthorized', {
          code: 'notion_unauthorized',
          message:
            'Your Notion connection expired. Reconnect Notion and try again.',
        })
      );

      const error = await backend.searchTopLevelPages('').catch((e) => e);

      expect(error).toBeInstanceOf(UserNotice);
      expect(error.code).toBe('notion_unauthorized');
      expect(api.redirectToLogin).not.toHaveBeenCalled();
    });

    it('bounces an expired 2anki session to login like search does', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(401, false, 'Unauthorized', {
          message: 'Authentication required',
        })
      );

      const error = await backend.searchTopLevelPages('').catch((e) => e);

      expect(error.status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalled();
    });

    it('tags a Notion outage with its status, code and path', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(503, false, 'Service Unavailable', {
          code: 'notion_unavailable',
          message: 'Notion is unavailable',
        })
      );

      const error = await backend.searchTopLevelPages('').catch((e) => e);

      expect(error).toMatchObject({
        status: 503,
        code: 'notion_unavailable',
        method: 'POST',
      });
      expect(error.url).toMatch(/notion\/top-level-pages$/);
      expect(api.redirectToLogin).not.toHaveBeenCalled();
    });
  });

  describe('restartClaudeJob', () => {
    it('should call post with the correct URL and empty payload', async () => {
      const mockResponse = createMockResponse(202, true);
      vi.mocked(api.post).mockResolvedValue(mockResponse);

      await backend.restartClaudeJob('abc-123');

      expect(api.post).toHaveBeenCalledWith(
        expect.stringContaining('upload/jobs/abc-123/restart'),
        {}
      );
    });

    it.each([
      [
        'a provider refusal',
        { code: 'ai_provider_unavailable', message: 'Pick another provider.' },
        'Pick another provider.',
      ],
      [
        'a gone workspace',
        { code: 'workspace_gone', error: 'Workspace files are gone' },
        'Workspace files are gone',
      ],
    ])('throws the status, code and text of %s', async (_label, body, text) => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(409, false, 'Conflict', body)
      );

      await expect(backend.restartClaudeJob('abc-123')).rejects.toMatchObject({
        status: 409,
        code: body.code,
        message: text,
      });
    });
  });

  describe('resetUserCardOptions', () => {
    it('calls DELETE on the card-options endpoint', async () => {
      const mockResponse = createMockResponse(204, true);
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.resetUserCardOptions()).resolves.toBeUndefined();
      expect(api.del).toHaveBeenCalledWith(
        '/api/users/me/preferences/card-options'
      );
    });

    it('throws on non-2xx response', async () => {
      const mockResponse = createMockResponse(
        500,
        false,
        'Internal Server Error'
      );
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.resetUserCardOptions()).rejects.toThrow(
        'Failed to reset card options: 500'
      );
    });

    it('resolves when response is null', async () => {
      vi.mocked(api.del).mockResolvedValue(null);

      await expect(backend.resetUserCardOptions()).resolves.toBeUndefined();
    });

    it('redirects to login and throws a tagged 401 on an expired session', async () => {
      const mockResponse = createMockResponse(401, false);
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      const error = await backend.resetUserCardOptions().catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as { status?: number }).status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalled();
    });
  });

  describe('getCheckoutPrices', () => {
    it('returns the parsed prices when the api helper resolves a v2 body', async () => {
      vi.mocked(api.get).mockResolvedValue({
        cohort: 'v2',
        legacy: false,
        monthly: { cents: 799 },
        annual: { cents: 6400 },
        lockInDeadline: null,
      });

      const prices = await backend.getCheckoutPrices();

      expect(prices).toEqual({
        cohort: 'v2',
        legacy: false,
        monthly: { cents: 799 },
        annual: { cents: 6400 },
        lockInDeadline: null,
      });
      expect(api.get).toHaveBeenCalledWith('/api/checkout/prices');
    });

    it('preserves the legacy cohort and lock-in deadline', async () => {
      vi.mocked(api.get).mockResolvedValue({
        cohort: 'legacy',
        legacy: true,
        monthly: { cents: 600 },
        annual: { cents: 6000 },
        lockInDeadline: '2026-06-21T21:59:00.000Z',
      });

      const prices = await backend.getCheckoutPrices();

      expect(prices).toEqual({
        cohort: 'legacy',
        legacy: true,
        monthly: { cents: 600 },
        annual: { cents: 6000 },
        lockInDeadline: '2026-06-21T21:59:00.000Z',
      });
    });

    it('returns null when the api helper resolves undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.getCheckoutPrices()).resolves.toBeNull();
    });

    it('returns null when required fields are missing', async () => {
      vi.mocked(api.get).mockResolvedValue({ legacy: true });

      await expect(backend.getCheckoutPrices()).resolves.toBeNull();
    });

    it('returns null when the api helper throws', async () => {
      vi.mocked(api.get).mockRejectedValue(new Error('network down'));

      await expect(backend.getCheckoutPrices()).resolves.toBeNull();
    });
  });

  describe('get()-based methods consume the parsed body', () => {
    it('listAnkifyClients returns the resolved array', async () => {
      vi.mocked(api.get).mockResolvedValue([{ id: 1 }, { id: 2 }]);

      const clients = await backend.listAnkifyClients();

      expect(clients).toEqual([{ id: 1 }, { id: 2 }]);
      expect(api.get).toHaveBeenCalledWith('/api/ankify/clients');
    });

    it('listAnkifyClients falls back to an empty array on undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.listAnkifyClients()).resolves.toEqual([]);
    });

    it('getAnkifyExportSchedule returns the resolved schedule', async () => {
      const schedule = {
        id: 7,
        owner: 42,
        database_id: 'db-1',
        time_of_day: '08:00',
        timezone: 'UTC',
        date_range_days: null,
        enabled: true,
        last_run_at: null,
      };
      vi.mocked(api.get).mockResolvedValue(schedule);

      await expect(backend.getAnkifyExportSchedule()).resolves.toEqual(
        schedule
      );
      expect(api.get).toHaveBeenCalledWith('/api/ankify/exports/schedule');
    });

    it('getAnkifyExportSchedule falls back to null on undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.getAnkifyExportSchedule()).resolves.toBeNull();
    });

    it('listAnkifySubscriptions returns the resolved array', async () => {
      const subscriptions = [
        {
          id: 1,
          notion_page_id: 'page-1',
          notion_page_title: 'Tracker',
          notion_page_url: null,
          notion_page_icon: null,
          enabled: true,
          last_polled_at: null,
          last_synced_at: null,
          last_error: null,
        },
      ];
      vi.mocked(api.get).mockResolvedValue(subscriptions);

      await expect(backend.listAnkifySubscriptions()).resolves.toEqual(
        subscriptions
      );
      expect(api.get).toHaveBeenCalledWith('/api/ankify/subscriptions');
    });

    it('listAnkifyConflicts returns the resolved array', async () => {
      const conflicts = [
        {
          id: 3,
          source_id: 'src-1',
          anki_note_id: 99,
          kind: 'content',
          notion_snapshot: { front: 'Q', back: 'A' },
          anki_snapshot: { front: 'Q', back: 'B' },
          created_at: '2026-06-11T00:00:00.000Z',
        },
      ];
      vi.mocked(api.get).mockResolvedValue(conflicts);

      await expect(backend.listAnkifyConflicts()).resolves.toEqual(conflicts);
      expect(api.get).toHaveBeenCalledWith(
        '/api/ankify/conflicts?status=pending'
      );
    });

    it('checkAnkifyActiveClientReady returns the resolved status', async () => {
      vi.mocked(api.get).mockResolvedValue({ ready: true });

      await expect(backend.checkAnkifyActiveClientReady()).resolves.toEqual({
        ready: true,
      });
      expect(api.get).toHaveBeenCalledWith('/api/ankify/clients/active/ready');
    });

    it('checkAnkifyActiveClientReady falls back to unreachable on undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.checkAnkifyActiveClientReady()).resolves.toEqual({
        ready: false,
        reason: 'unreachable',
      });
    });

    it('checkAnkifyAnkiWebStatus posts the probe and returns the status', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(200, true, 'OK', { status: 'linked' })
      );

      await expect(backend.checkAnkifyAnkiWebStatus()).resolves.toEqual({
        status: 'linked',
      });
      expect(api.post).toHaveBeenCalledWith(
        '/api/ankify/clients/active/anki-web-status',
        {}
      );
      expect(api.get).not.toHaveBeenCalled();
    });

    it('checkAnkifyAnkiWebStatus throws the server message on a failed probe', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(403, false, 'Forbidden', {
          message: 'Ankify access required',
        })
      );

      await expect(backend.checkAnkifyAnkiWebStatus()).rejects.toThrow(
        'Ankify access required'
      );
    });

    it('checkAnkifyAnkiWebStatus redirects to login and throws a tagged 401 on an expired session', async () => {
      vi.mocked(api.post).mockResolvedValue(createMockResponse(401, false));

      const error = await backend.checkAnkifyAnkiWebStatus().catch((e) => e);

      expect((error as { status?: number }).status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalledTimes(1);
    });

    it('listAnkifyNotionDatabases returns the resolved array', async () => {
      const databases = [
        { id: 'db-1', title: 'Reviews', url: null, has_review_shape: true },
      ];
      vi.mocked(api.get).mockResolvedValue(databases);

      await expect(backend.listAnkifyNotionDatabases()).resolves.toEqual(
        databases
      );
      expect(api.get).toHaveBeenCalledWith('/api/ankify/notion/databases');
    });

    it('getSettings returns the payload from the resolved body', async () => {
      vi.mocked(api.get).mockResolvedValue({
        payload: { FLASHCARD: 'toggle' },
      });

      await expect(backend.getSettings('page-1')).resolves.toEqual({
        FLASHCARD: 'toggle',
      });
      expect(api.get).toHaveBeenCalledWith('/api/settings/find/page-1');
    });

    it('getSettings returns null when the body is undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.getSettings('page-1')).resolves.toBeNull();
    });

    it('listSettings returns the resolved body', async () => {
      const body = {
        items: [{ pageId: 'p1', title: 'A', updatedAt: null }],
      };
      vi.mocked(api.get).mockResolvedValue(body);

      await expect(backend.listSettings()).resolves.toEqual(body);
      expect(api.get).toHaveBeenCalledWith('/api/settings/list');
    });

    it('listSettings falls back to an empty items list on undefined', async () => {
      vi.mocked(api.get).mockResolvedValue(undefined);

      await expect(backend.listSettings()).resolves.toEqual({ items: [] });
    });
  });

  describe('favorites on an expired session', () => {
    it('addFavorite redirects to login and throws a tagged 401 on an expired session', async () => {
      vi.mocked(api.post).mockResolvedValue(createMockResponse(401, false));

      const error = await backend.addFavorite('page-1', 'page').catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as { status?: number }).status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalled();
    });

    it('deleteFavorite redirects to login and throws a tagged 401 on an expired session', async () => {
      vi.mocked(api.post).mockResolvedValue(createMockResponse(401, false));

      const error = await backend.deleteFavorite('page-1').catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as { status?: number }).status).toBe(401);
      expect(api.redirectToLogin).toHaveBeenCalled();
    });

    it('addFavorite does not redirect on a plain failure', async () => {
      vi.mocked(api.post).mockResolvedValue(createMockResponse(500, false));

      await expect(backend.addFavorite('page-1', 'page')).resolves.toBe(false);
      expect(api.redirectToLogin).not.toHaveBeenCalled();
    });
  });

  describe('getRules', () => {
    it('returns the saved rule for the page', async () => {
      const rule = {
        flashcard_is: 'toggle',
        deck_is: 'page',
        sub_deck_is: 'child_page',
        tags_is: 'heading',
        email_notification: false,
      };
      vi.mocked(api.get).mockResolvedValue(rule);

      await expect(backend.getRules('page-xyz')).resolves.toEqual(rule);
      expect(api.get).toHaveBeenCalledWith('/api/rules/find/page-xyz');
    });

    it('returns null without logging an error when the page has no saved rule', async () => {
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      vi.mocked(api.get).mockRejectedValue(
        new SyntaxError('Unexpected end of JSON input')
      );

      await expect(backend.getRules('page-xyz')).resolves.toBeNull();
      expect(consoleError).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it('returns null and logs when the request fails', async () => {
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      vi.mocked(api.get).mockRejectedValue(new Error('Network error'));

      await expect(backend.getRules('page-xyz')).resolves.toBeNull();
      expect(consoleError).toHaveBeenCalledTimes(1);
      consoleError.mockRestore();
    });
  });

  describe('saveRules', () => {
    it('posts the rules as comma-joined lists for the page', async () => {
      vi.mocked(api.post).mockResolvedValue(createMockResponse(201, true));

      await expect(
        backend.saveRules(
          'page-xyz',
          ['toggle', 'callout'],
          ['page'],
          ['child_page'],
          'heading',
          true
        )
      ).resolves.toBeUndefined();
      expect(api.post).toHaveBeenCalledWith('/api/rules/create/page-xyz', {
        payload: {
          FLASHCARD: 'toggle,callout',
          DECK: 'page',
          SUB_DECKS: 'child_page',
          TAGS: 'heading',
          EMAIL_NOTIFICATION: true,
        },
      });
    });

    it('throws the server message when the rules are rejected', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(400, false, 'Bad Request', {
          message: 'Choose at least one block type to turn into flashcards.',
        })
      );

      await expect(
        backend.saveRules('page-xyz', [], ['page'], [], 'heading', false)
      ).rejects.toThrow(
        'Choose at least one block type to turn into flashcards.'
      );
    });

    it('throws a status error when the rejection has no message', async () => {
      vi.mocked(api.post).mockResolvedValue(
        createMockResponse(400, false, 'Bad Request')
      );

      await expect(
        backend.saveRules(
          'page-xyz',
          ['toggle'],
          ['page'],
          [],
          'heading',
          false
        )
      ).rejects.toThrow('Failed to save rules: 400');
    });
  });

  describe('deleteRules', () => {
    it('calls DELETE on the rules endpoint with the page id', async () => {
      const mockResponse = createMockResponse(204, true);
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteRules('page-xyz')).resolves.toBeUndefined();
      expect(api.del).toHaveBeenCalledWith('/api/rules/page-xyz');
    });

    it('throws on non-2xx response', async () => {
      const mockResponse = createMockResponse(
        500,
        false,
        'Internal Server Error'
      );
      vi.mocked(api.del).mockResolvedValue(mockResponse);

      await expect(backend.deleteRules('page-xyz')).rejects.toThrow(
        'Failed to delete rules: 500'
      );
    });
  });

  describe('getAnonymousRecoveredDeck', () => {
    const token = '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b';

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('returns the stored deck as a blob', async () => {
      const blob = new Blob(['apkg']);
      const fetchMock = vi.fn().mockResolvedValue({
        status: 200,
        headers: new Headers({ 'Content-Type': 'application/octet-stream' }),
        blob: () => Promise.resolve(blob),
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(backend.getAnonymousRecoveredDeck(token)).resolves.toBe(
        blob
      );
      expect(fetchMock).toHaveBeenCalledWith(`/api/download/recover/${token}`, {
        credentials: 'include',
      });
    });

    it('rejects a 200 that is not a deck', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          status: 200,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          blob: () => Promise.resolve(new Blob(['{"success":true}'])),
        })
      );

      await expect(
        backend.getAnonymousRecoveredDeck(token)
      ).resolves.toBeNull();
    });

    it('rejects an empty body', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          status: 200,
          headers: new Headers({ 'Content-Type': 'application/octet-stream' }),
          blob: () => Promise.resolve(new Blob([])),
        })
      );

      await expect(
        backend.getAnonymousRecoveredDeck(token)
      ).resolves.toBeNull();
    });

    it('returns null when nothing was stored', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 404 }));

      await expect(
        backend.getAnonymousRecoveredDeck(token)
      ).resolves.toBeNull();
    });

    it.each([429, 502, 503, 504])(
      'says storage is busy on a %i, so the caller keeps the deck and offers a retry',
      async (status) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status }));

        await expect(
          backend.getAnonymousRecoveredDeck(token)
        ).rejects.toBeInstanceOf(RecoveryStorageBusyError);
      }
    );

    it('returns null for a token the server refuses as malformed', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 400 }));

      await expect(
        backend.getAnonymousRecoveredDeck(token)
      ).resolves.toBeNull();
    });

    it.each([401, 403, 500])(
      'says the deck is unavailable on a %i rather than reading it as gone',
      async (status) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status }));

        await expect(
          backend.getAnonymousRecoveredDeck(token)
        ).rejects.toBeInstanceOf(RecoveryUnavailableError);
      }
    );
  });

  describe('getCheckoutReceipt', () => {
    const receipt = {
      amount: 600,
      currency: 'USD',
      kind: 'pass_24h',
      anonymous: false,
      transactionId:
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('returns the receipt on a 200 with a well-formed body', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue(createMockResponse(200, true, '', receipt));
      vi.stubGlobal('fetch', fetchMock);

      await expect(backend.getCheckoutReceipt('cs_ok')).resolves.toEqual({
        status: 'ok',
        receipt,
      });
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/checkout/receipt?session_id=cs_ok',
        { credentials: 'include' }
      );
    });

    it.each([400, 401, 403, 404])(
      'treats a %i as not_found so the caller never retries it',
      async (status) => {
        vi.stubGlobal(
          'fetch',
          vi.fn().mockResolvedValue(createMockResponse(status, false))
        );

        await expect(backend.getCheckoutReceipt('cs_gone')).resolves.toEqual({
          status: 'not_found',
        });
      }
    );

    it.each([429, 500, 502, 503])(
      'treats a %i as transient so the caller retries it',
      async (status) => {
        vi.stubGlobal(
          'fetch',
          vi.fn().mockResolvedValue(createMockResponse(status, false))
        );

        await expect(backend.getCheckoutReceipt('cs_busy')).resolves.toEqual({
          status: 'transient',
        });
      }
    );

    it('treats a receipt without a transaction id as not_found, so no purchase is reported under the session id', async () => {
      const { transactionId: _omitted, ...withoutId } = receipt;
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(createMockResponse(200, true, '', withoutId))
      );

      await expect(backend.getCheckoutReceipt('cs_old')).resolves.toEqual({
        status: 'not_found',
      });
    });

    it('treats a network failure as transient', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
      );

      await expect(backend.getCheckoutReceipt('cs_offline')).resolves.toEqual({
        status: 'transient',
      });
    });

    it('treats a 200 with a null body as not_found', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: () => Promise.resolve(null),
        })
      );

      await expect(backend.getCheckoutReceipt('cs_null')).resolves.toEqual({
        status: 'not_found',
      });
    });

    it('treats a 200 with a malformed body as not_found', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            createMockResponse(200, true, '', { amount: '6.00' })
          )
      );

      await expect(backend.getCheckoutReceipt('cs_bad')).resolves.toEqual({
        status: 'not_found',
      });
    });
  });

  describe('logout', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      resetPendingUploadStoreForTests();
    });

    it('forgets an upload the account left pending on this device', async () => {
      resetPendingUploadStoreForTests();
      vi.stubGlobal('location', { href: '' });
      vi.stubGlobal('localStorage', {
        clear: vi.fn(),
        getItem: vi.fn(() => null),
      });
      vi.stubGlobal('sessionStorage', { clear: vi.fn() });
      vi.mocked(api.post).mockResolvedValue(createMockResponse(200, true));
      await getPendingUploadStore().save({
        files: [new File(['x'], 'notes.pdf')],
        filename: 'notes.pdf',
        sizeBytes: 1,
        submittedAt: Date.now(),
        recoveryToken: null,
        ownerId: 7,
        aiFlag: null,
      });

      await backend.logout();

      expect(await getPendingUploadStore().load()).toBeNull();
    });

    it.each([
      ['logout', () => backend.logout(), 'users/logout'],
      [
        'logoutEverywhere',
        () => backend.logoutEverywhere(),
        'users/logout-everywhere',
      ],
    ])(
      'asks the server to clear the HttpOnly session cookie instead of clearing it in the page (%s)',
      async (_label, signOut, endpoint) => {
        vi.stubGlobal('indexedDB', undefined);
        vi.stubGlobal('location', { href: '' });
        vi.stubGlobal('localStorage', {
          clear: vi.fn(),
          getItem: vi.fn(() => null),
        });
        vi.stubGlobal('sessionStorage', { clear: vi.fn() });
        vi.mocked(api.post).mockResolvedValue(createMockResponse(200, true));
        const page = { cookie: 'token=page-set' };
        vi.stubGlobal('document', page);

        await signOut();

        expect(api.post).toHaveBeenCalledWith(
          expect.stringContaining(endpoint),
          {}
        );
        expect(page.cookie).toBe('token=page-set');
      }
    );

    it.each([
      ['logout', () => backend.logout()],
      ['logoutEverywhere', () => backend.logoutEverywhere()],
    ])(
      'forgets every file held on this device for a sign-in (%s)',
      async (_label, signOut) => {
        const held: RecordStore[] = [];
        setHeldFileRecordsForTests(() => {
          const records = memoryRecords(true);
          held.push(records);
          return records;
        });
        try {
          vi.stubGlobal('location', { href: '' });
          vi.stubGlobal('localStorage', {
            clear: vi.fn(),
            getItem: vi.fn(() => null),
          });
          vi.stubGlobal('sessionStorage', { clear: vi.fn() });
          vi.mocked(api.post).mockResolvedValue(createMockResponse(200, true));
          heldFileStoreOnThisDevice('aiGift');
          heldFileStoreOnThisDevice('print');
          const record = {
            files: [new File(['deck'], 'Biology.apkg')],
            savedAt: Date.now(),
            token: 'tab',
            ownerId: 7,
          };
          await Promise.all(held.map((records) => records.put(record)));

          await signOut();

          expect(held).toHaveLength(2);
          expect(
            await Promise.all(held.map((records) => records.get()))
          ).toEqual([null, null]);
        } finally {
          setHeldFileRecordsForTests(null);
        }
      }
    );

    it.each([
      ['logout', () => backend.logout()],
      ['logoutEverywhere', () => backend.logoutEverywhere()],
    ])(
      'forgets the deck a signed-out pass bought on this device (%s)',
      async (_label, signOut) => {
        resetLastDeckStoreForTests();
        vi.stubGlobal('indexedDB', undefined);
        vi.stubGlobal('location', { href: '' });
        vi.stubGlobal('localStorage', {
          clear: vi.fn(),
          getItem: vi.fn(() => null),
        });
        vi.stubGlobal('sessionStorage', { clear: vi.fn() });
        vi.mocked(api.post).mockResolvedValue(createMockResponse(200, true));
        await getLastDeckStore().save({
          recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
          deckName: 'Biology.apkg',
          savedAt: Date.now(),
        });

        await signOut();

        expect(await getLastDeckStore().load()).toBeNull();
        resetLastDeckStoreForTests();
      }
    );

    describe('sign-out failures', () => {
      beforeEach(() => {
        resetLastDeckStoreForTests();
        vi.stubGlobal('indexedDB', undefined);
        vi.stubGlobal('location', { href: '' });
        vi.stubGlobal('localStorage', {
          clear: vi.fn(),
          getItem: vi.fn(() => null),
        });
        vi.stubGlobal('sessionStorage', { clear: vi.fn() });
      });

      afterEach(() => {
        resetLastDeckStoreForTests();
      });

      const saveLastDeck = () =>
        getLastDeckStore().save({
          recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
          deckName: 'Biology.apkg',
          savedAt: Date.now(),
        });

      const expectLocalDataCleared = async () => {
        expect(localStorage.clear).toHaveBeenCalledTimes(1);
        expect(sessionStorage.clear).toHaveBeenCalledTimes(1);
        expect(await getLastDeckStore().load()).toBeNull();
      };

      it.each([
        ['ok', 200, true],
        ['already signed out', 401, false],
      ])(
        'logout clears local data and leaves the page when the server answers %s',
        async (_label, status, ok) => {
          vi.mocked(api.post).mockResolvedValue(createMockResponse(status, ok));
          await saveLastDeck();

          await backend.logout();

          await expectLocalDataCleared();
          expect(globalThis.location.href).toBe('/');
        }
      );

      it('logout clears local data but stays on the page when the server errors', async () => {
        vi.mocked(api.post).mockResolvedValue(createMockResponse(500, false));
        await saveLastDeck();

        await expect(backend.logout()).rejects.toBeInstanceOf(
          SignOutFailedError
        );
        await expectLocalDataCleared();
        expect(globalThis.location.href).toBe('');
      });

      it('logout clears local data but stays on the page when the request never reaches the server', async () => {
        vi.mocked(api.post).mockRejectedValue(new TypeError('Failed to fetch'));
        await saveLastDeck();

        await expect(backend.logout()).rejects.toBeInstanceOf(
          SignOutFailedError
        );
        await expectLocalDataCleared();
        expect(globalThis.location.href).toBe('');
      });

      it('logoutEverywhere leaves for the login page once every session is gone', async () => {
        vi.mocked(api.post).mockResolvedValue(createMockResponse(200, true));

        await backend.logoutEverywhere();

        expect(globalThis.location.href).toBe('/login');
      });

      it.each([
        ['401', () => createMockResponse(401, false)],
        ['500', () => createMockResponse(500, false)],
      ])(
        'logoutEverywhere reports that other sessions may remain on %s and stays on the page',
        async (_label, response) => {
          vi.mocked(api.post).mockResolvedValue(response());

          await expect(backend.logoutEverywhere()).rejects.toBeInstanceOf(
            SignOutEverywhereFailedError
          );
          expect(globalThis.location.href).toBe('');
        }
      );

      it('logoutEverywhere reports that other sessions may remain when the request never reaches the server', async () => {
        vi.mocked(api.post).mockRejectedValue(new TypeError('Failed to fetch'));

        await expect(backend.logoutEverywhere()).rejects.toBeInstanceOf(
          SignOutEverywhereFailedError
        );
        expect(globalThis.location.href).toBe('');
      });
    });
  });
});
