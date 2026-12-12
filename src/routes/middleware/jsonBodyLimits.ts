import express, { type RequestHandler } from 'express';

import { getOwner } from '../../lib/User/getOwner';

const MB = 1024 * 1024;

export const DEFAULT_JSON_BODY_LIMIT_BYTES = 1 * MB;

type JsonRouteMethod = 'post' | 'put' | 'patch';

interface LargeJsonRoute {
  method: JsonRouteMethod;
  path: string;
  limitBytes: number;
}

export const PHOTO_TO_DECK_PATH = '/api/image-occlusion/photo-to-deck';
export const MCP_PATH = '/mcp';
export const CHAT_MESSAGE_PATH = '/api/chat/message';
export const DOWNLOAD_EDITED_APKG_PATH = '/api/apkg/:key/download-edited';
export const SAVE_USER_TEMPLATES_PATH = '/api/templates/user';
export const CREATE_TEMPLATES_PATH = '/api/templates/create';
export const EXPORT_TEMPLATE_PATH = '/api/templates/export';

export const MCP_ALIAS_PATHS = ['/mc', '/mcp.'];
export const SITE_ROOT_PATH = '/';

export const LARGE_JSON_ROUTES: readonly LargeJsonRoute[] = [
  { method: 'post', path: PHOTO_TO_DECK_PATH, limitBytes: 20 * MB },
  { method: 'post', path: MCP_PATH, limitBytes: 20 * MB },
  { method: 'post', path: CHAT_MESSAGE_PATH, limitBytes: 4 * MB },
  { method: 'post', path: DOWNLOAD_EDITED_APKG_PATH, limitBytes: 50 * MB },
  { method: 'put', path: SAVE_USER_TEMPLATES_PATH, limitBytes: 10 * MB },
  { method: 'post', path: CREATE_TEMPLATES_PATH, limitBytes: 10 * MB },
  { method: 'post', path: EXPORT_TEMPLATE_PATH, limitBytes: 10 * MB },
];

const deferredToRoute = new WeakSet<express.Request>();

function isTooLarge(err: unknown): err is { length?: number; limit?: number } {
  return (err as { type?: string } | null)?.type === 'entity.too.large';
}

function parseJson(limitBytes: number, route: string): RequestHandler {
  const parse = express.json({ limit: limitBytes });
  return (req, res, next) =>
    parse(req, res, (err?: unknown) => {
      if (isTooLarge(err)) {
        console.info(
          JSON.stringify({
            event: 'json_body_too_large',
            route,
            method: req.method,
            limit_bytes: limitBytes,
            length: err.length ?? null,
          })
        );
      }
      next(err);
    });
}

function findLargeRoute(method: JsonRouteMethod, path: string): LargeJsonRoute {
  const route = LARGE_JSON_ROUTES.find(
    (candidate) => candidate.method === method && candidate.path === path
  );
  if (route == null) {
    throw new Error(
      `No JSON body limit is listed for ${method.toUpperCase()} ${path}`
    );
  }
  return route;
}

export function routeJsonBody(
  method: JsonRouteMethod,
  path: string
): RequestHandler {
  const route = findLargeRoute(method, path);
  return parseJson(route.limitBytes, `${method.toUpperCase()} ${route.path}`);
}

export function routeJsonBodyForSignedIn(
  method: JsonRouteMethod,
  path: string
): RequestHandler {
  const route = findLargeRoute(method, path);
  const label = `${method.toUpperCase()} ${route.path}`;
  const parseSignedIn = parseJson(route.limitBytes, label);
  const parseSignedOut = parseJson(
    DEFAULT_JSON_BODY_LIMIT_BYTES,
    `${label} signed-out`
  );
  return (req, res, next) => {
    if (getOwner(res) == null) {
      parseSignedOut(req, res, next);
      return;
    }
    parseSignedIn(req, res, next);
  };
}

export function defaultJsonBody(): RequestHandler[] {
  const markLargeRoutes = express.Router();
  const markDeferred: RequestHandler = (req, _res, next) => {
    deferredToRoute.add(req);
    next();
  };
  for (const route of LARGE_JSON_ROUTES) {
    markLargeRoutes[route.method](route.path, markDeferred);
  }
  markLargeRoutes.all(MCP_ALIAS_PATHS, markDeferred);
  markLargeRoutes.post(SITE_ROOT_PATH, markDeferred);
  const parse = parseJson(DEFAULT_JSON_BODY_LIMIT_BYTES, 'default');
  const parseUnlessDeferred: RequestHandler = (req, res, next) => {
    if (deferredToRoute.has(req)) {
      next();
      return;
    }
    parse(req, res, next);
  };
  return [markLargeRoutes, parseUnlessDeferred];
}
