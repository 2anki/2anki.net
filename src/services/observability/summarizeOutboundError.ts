import { redactLogText } from '../../lib/log/redactLogText';

export interface OutboundErrorSummary {
  message: string;
  status: number | null;
  code: string | null;
  providerCode: string | null;
  type: string | null;
  requestId: string | null;
}

const MAX_MESSAGE_LENGTH = 200;
const MAX_PROVIDER_CODE_LENGTH = 100;
const MAX_IDENTIFIER_LENGTH = 100;

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

const readProperty = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value != null
    ? (value as Record<string, unknown>)[key]
    : undefined;

const providerCodeFrom = (responseData: unknown): string | null => {
  const providerCode =
    stringOrNull(readProperty(responseData, 'code')) ??
    stringOrNull(readProperty(responseData, 'error'));
  return providerCode?.slice(0, MAX_PROVIDER_CODE_LENGTH) ?? null;
};

const cappedStringOrNull = (value: unknown): string | null =>
  stringOrNull(value)?.slice(0, MAX_IDENTIFIER_LENGTH) ?? null;

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;

export const summarizeOutboundError = (
  error: unknown
): OutboundErrorSummary => {
  const message = error instanceof Error ? error.message : String(error);
  const response = readProperty(error, 'response');
  return {
    message: redactLogText(message).slice(0, MAX_MESSAGE_LENGTH),
    status:
      numberOrNull(readProperty(response, 'status')) ??
      numberOrNull(readProperty(error, 'statusCode')) ??
      numberOrNull(readProperty(error, 'code')),
    code: stringOrNull(readProperty(error, 'code')),
    providerCode: providerCodeFrom(readProperty(response, 'data')),
    type: cappedStringOrNull(readProperty(error, 'type')),
    requestId: cappedStringOrNull(readProperty(error, 'requestId')),
  };
};
