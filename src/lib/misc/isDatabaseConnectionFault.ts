// pg and knex raise these with no code when the database connection drops or
// the pool cannot hand one out; knex prefixes a failed query's text and its
// bound values as "<sql> - <message>". Matching is on the whole suffix, so
// 'Connection terminated due to connection timeout' needs its own entry: the
// shorter 'Connection terminated' does not match it.
const DATABASE_CONNECTION_FAULTS = [
  'Connection terminated unexpectedly',
  'Connection terminated',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
  'Query read timeout',
  'Unable to acquire a connection',
];

// A socket reset under a running query carries code ECONNRESET, the same code
// as a client abort, so only the knex query prefix marks it as ours.
const QUERY_ONLY_FAULTS = ['read ECONNRESET', 'write ECONNRESET'];

function matchedFault(message: string): string | null {
  const standalone = DATABASE_CONNECTION_FAULTS.find(
    (fault) => message === fault || message.endsWith(` - ${fault}`)
  );
  if (standalone != null) return standalone;
  return (
    QUERY_ONLY_FAULTS.find((fault) => message.endsWith(` - ${fault}`)) ?? null
  );
}

export function isDatabaseConnectionFault(message: string): boolean {
  return matchedFault(message) != null;
}

// V8 writes the stack heading from the message knex rewrote, so the query can
// hold a line that looks like a frame; the frames start where the original
// heading ends, never at the first "at".
function framesAfterHeading(err: Error): string {
  const heading = `${err.name}: ${err.message}`;
  if (err.stack?.startsWith(heading)) return err.stack.slice(heading.length);
  return '';
}

// Identifiers only: pg's detail, where, hint and internalQuery can carry
// the row's values.
const LOGGABLE_DATABASE_FIELDS = [
  'code',
  'errno',
  'severity',
  'schema',
  'table',
  'column',
  'constraint',
  'routine',
] as const;

function loggableFields(err: Error): Record<string, unknown> {
  const source = err as unknown as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const field of LOGGABLE_DATABASE_FIELDS) {
    if (source[field] !== undefined) fields[field] = source[field];
  }
  return fields;
}

// knex puts the query and its bound values (emails, ids) in the message and
// stack of a connection fault, and pg puts a conflicting value in detail;
// logs and stored events keep only the fault and the identifiers.
export function withoutQueryText(err: Error): Error {
  const fault = matchedFault(err.message);
  if (fault == null && !('detail' in err)) return err;
  const message = fault ?? err.message;
  const loggable = new Error(message);
  loggable.name = err.name;
  loggable.stack = `${err.name}: ${message}${framesAfterHeading(err)}`;
  return Object.assign(loggable, loggableFields(err));
}
