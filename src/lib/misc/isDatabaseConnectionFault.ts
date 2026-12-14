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

const FIRST_STACK_FRAME = /\n\s+at /;

function stackWithMessage(
  stack: string | undefined,
  name: string,
  message: string
): string {
  const heading = `${name}: ${message}`;
  if (stack == null) return heading;
  const frameStart = stack.search(FIRST_STACK_FRAME);
  return frameStart === -1 ? heading : heading + stack.slice(frameStart);
}

// knex puts the query and its bound values (emails, ids) in the message and
// stack of a connection fault; logs and stored events keep only the fault.
export function withoutQueryText(err: Error): Error {
  const fault = matchedFault(err.message);
  if (fault == null) return err;
  const loggable = new Error(fault);
  loggable.name = err.name;
  loggable.stack = stackWithMessage(err.stack, err.name, fault);
  const { code, errno } = err as { code?: unknown; errno?: unknown };
  return Object.assign(loggable, { code, errno });
}
