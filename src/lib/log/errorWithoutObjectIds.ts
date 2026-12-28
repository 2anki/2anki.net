import { errorName } from './errorName';
import { redactLogText } from './redactLogText';

export interface LoggableError {
  name: string;
  code?: string | number;
  message: string;
  stack?: string;
}

const HEX = '[0-9a-fA-F]';
const NOT_HEX_BEFORE = '(?<![0-9a-fA-F-])';
const NOT_HEX_AFTER = '(?![0-9a-fA-F])';

// A workspace directory is named after its id, which is also the deck's
// /download/<id> link, and a Notion job's object id is its page id, so a file
// path or API message in an error hands out the deck (CWE-532).
const OBJECT_ID = new RegExp(
  `${NOT_HEX_BEFORE}(?:${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}|${HEX}{32})${NOT_HEX_AFTER}`,
  'g'
);

function withoutObjectIds(text: string): string {
  return redactLogText(text.replace(OBJECT_ID, () => '<redacted>'));
}

function loggableCode(error: unknown): string | number | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' || typeof code === 'number'
    ? code
    : undefined;
}

export function errorWithoutObjectIds(error: unknown): LoggableError {
  if (!(error instanceof Error)) {
    return { name: 'Error', message: withoutObjectIds(String(error)) };
  }
  const code = loggableCode(error);
  return {
    name: errorName(error),
    ...(code == null ? {} : { code }),
    message: withoutObjectIds(error.message),
    ...(error.stack == null ? {} : { stack: withoutObjectIds(error.stack) }),
  };
}
