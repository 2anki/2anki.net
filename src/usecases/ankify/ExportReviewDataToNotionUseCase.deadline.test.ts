import http from 'node:http';
import { AddressInfo } from 'node:net';

import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { INotionRepository } from '../../data_layer/NotionRespository';
import { AnkiConnectUnreachableError } from '../../services/ankify/AnkiConnectClient';
import { ankiConnectFactory } from '../../services/ankify/buildAnkiConnectClient';
import { ExportReviewDataToNotionUseCase } from './ExportReviewDataToNotionUseCase';

const HISTORY = [
  ['2030-03-03', 5],
  ['2030-03-05', 12],
  ['2030-03-04', 9],
];

describe('ExportReviewDataToNotionUseCase with a deadline', () => {
  let server: http.Server;
  let stalledAction: string | null;
  let onStall: () => void;
  let written: string[];
  let onWrite: () => void;

  beforeEach(async () => {
    stalledAction = null;
    onStall = () => undefined;
    onWrite = () => undefined;
    written = [];
    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const { action } = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (action === stalledAction) {
        res.write('{"result": [');
        setTimeout(() => onStall(), 50);
        return;
      }
      const result = action === 'getNumCardsReviewedByDay' ? HISTORY : [];
      res.end(JSON.stringify({ result, error: null }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const runExport = (deadline?: AbortSignal) =>
    new ExportReviewDataToNotionUseCase(
      {
        findActiveByOwner: async () => ({
          id: 1,
          anki_port: (server.address() as AddressInfo).port,
          anki_connect_api_key: null,
        }),
        touchLastActiveAt: async () => undefined,
      } as unknown as AnkifyClientsRepositoryInterface,
      { getNotionToken: async () => 'tok' } as unknown as INotionRepository,
      ankiConnectFactory,
      () => ({
        databases: { query: async () => ({ results: [] }) },
        pages: {
          create: async ({ properties }) => {
            written.push(
              (properties.Date as { date: { start: string } }).date.start
            );
            onWrite();
          },
        },
        getSchema: async () => ({
          properties: { Date: { type: 'date' }, Reviews: { type: 'number' } },
        }),
      })
    ).execute({
      owner: 42,
      databaseId: 'tracker',
      ankiConnectHost: '127.0.0.1',
      deadline,
    });

  it('writes the newest day first and stops before the next one once the deadline passes', async () => {
    const deadline = new AbortController();
    onWrite = () => deadline.abort();

    await expect(runExport(deadline.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    expect(written).toEqual(['2030-03-05']);
  });

  it('gives up on a review history that never finishes arriving', async () => {
    const deadline = new AbortController();
    stalledAction = 'getNumCardsReviewedByDay';
    onStall = () => deadline.abort();

    await expect(runExport(deadline.signal)).rejects.toBeInstanceOf(
      AnkiConnectUnreachableError
    );

    expect(written).toEqual([]);
  });

  it('writes no day without its study time when the deadline cuts that read short', async () => {
    const deadline = new AbortController();
    stalledAction = 'deckNames';
    onStall = () => deadline.abort();

    await expect(runExport(deadline.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });

    expect(written).toEqual([]);
  });

  it('keeps the order Anki returned for a manual export, which has no deadline', async () => {
    await runExport();

    expect(written).toEqual(['2030-03-03', '2030-03-05', '2030-03-04']);
  });
});
