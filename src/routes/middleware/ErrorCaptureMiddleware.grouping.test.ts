import { vi } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { makeErrorCaptureMiddleware } from './ErrorCaptureMiddleware';
import {
  IErrorEventRepository,
  ErrorEventInsert,
} from '../../data_layer/ErrorEventRepository';

function makeRepository(): IErrorEventRepository & {
  inserts: ErrorEventInsert[];
} {
  const inserts: ErrorEventInsert[] = [];
  return {
    inserts,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow() {
      return false;
    },
    async listGroups() {
      return [];
    },
    async countGroups() {
      return 0;
    },
    async latestSamples() {
      return [];
    },
    async resolveGroup() {},
    async reopenGroup() {},
  };
}

function makeReq(remoteAddress: string): Request {
  return {
    originalUrl: '/a',
    headers: {},
    socket: { remoteAddress },
  } as unknown as Request;
}

const makeRes = () => ({ locals: {} }) as unknown as Response;
const makeNext = () => vi.fn() as unknown as NextFunction;

describe('makeErrorCaptureMiddleware grouping', () => {
  it.each([
    [
      'a one-time token',
      'Not found: /users/r/fAkE0tOkEn1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT',
      'Not found: /users/r/fAkE9tOkEn8zY7xW6vU5tS4rQ3pO2nM1lK0jI9hG',
    ],
    [
      'a Notion connect challenge',
      'Connect failed for /api/notion/get-notion-link?challenge=fAkEcHaLlEnGe0aB1cD2eF3',
      'Connect failed for /api/notion/get-notion-link?challenge=fAkEcHaLlEnGe9zY8xW7vU6',
    ],
  ])(
    'groups errors that differ only by %s under one hash',
    async (_shape, first, second) => {
      const repo = makeRepository();
      const middleware = makeErrorCaptureMiddleware(repo);

      await middleware(
        new Error(first),
        makeReq('10.0.0.1'),
        makeRes(),
        makeNext()
      );
      await middleware(
        new Error(second),
        makeReq('10.0.0.2'),
        makeRes(),
        makeNext()
      );

      expect(repo.inserts).toHaveLength(2);
      expect(repo.inserts[0].message_hash).toBe(repo.inserts[1].message_hash);
    }
  );
});
