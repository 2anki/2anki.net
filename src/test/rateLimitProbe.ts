import express from 'express';
import { expect } from 'vitest';

export { startProbeServer } from './multipartProbe';

export const TOO_MANY_REQUESTS_BODY = {
  message: 'Too many requests. Try again in a minute.',
};

export interface ProbeRequest {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface ProbeResponse {
  status: number;
  body: unknown;
}

export const TEST_OWNER_HEADER = 'x-test-owner';

export function ownerFromTestHeader(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  res.locals.owner = Number(req.get(TEST_OWNER_HEADER) ?? '7');
  next();
}

export function passThrough(
  _req: express.Request,
  _res: express.Response,
  next: express.NextFunction
) {
  next();
}

export function answerReached(name: string) {
  return (_req: express.Request, res: express.Response) => {
    res.status(200).json({ reached: name });
  };
}

export function controllerThatAnswersReached() {
  return new Proxy(
    {},
    {
      get: (_target, property) => answerReached(String(property)),
    }
  );
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function sendTimes(
  baseUrl: string,
  request: ProbeRequest,
  times: number
): Promise<ProbeResponse[]> {
  const responses: ProbeResponse[] = [];
  for (let attempt = 0; attempt < times; attempt++) {
    const response = await fetch(`${baseUrl}${request.path}`, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      redirect: 'manual',
    });
    responses.push({ status: response.status, body: await readBody(response) });
  }
  return responses;
}

export async function expectLimitedAfter(
  baseUrl: string,
  request: ProbeRequest,
  limit: number,
  handler: string
) {
  const responses = await sendTimes(baseUrl, request, limit + 1);
  expect(responses.slice(0, limit)).toEqual(
    Array.from({ length: limit }, () => ({
      status: 200,
      body: { reached: handler },
    }))
  );
  expect(responses[limit]).toEqual({
    status: 429,
    body: TOO_MANY_REQUESTS_BODY,
  });
}

export function asOwner(request: ProbeRequest, owner: number): ProbeRequest {
  return {
    ...request,
    headers: { ...request.headers, [TEST_OWNER_HEADER]: String(owner) },
  };
}
