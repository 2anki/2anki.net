import { AnkiConnectClient, buildAnkiConnectUrl } from './AnkiConnectClient';

const fetchUntil =
  (deadline: AbortSignal): typeof fetch =>
  (input, init) =>
    fetch(input, {
      ...init,
      signal:
        init?.signal == null
          ? deadline
          : AbortSignal.any([init.signal, deadline]),
    });

export const ankiConnectFactory = (
  host: string,
  port: number,
  apiKey: string | null,
  deadline?: AbortSignal
): AnkiConnectClient =>
  new AnkiConnectClient(
    buildAnkiConnectUrl(host, port),
    deadline == null ? undefined : fetchUntil(deadline),
    undefined,
    apiKey
  );

export const ankiConnectSendFactory = (
  host: string,
  port: number,
  apiKey: string | null
): AnkiConnectClient =>
  new AnkiConnectClient(
    buildAnkiConnectUrl(host, port),
    undefined,
    undefined,
    apiKey,
    'response'
  );
