// pg and knex raise these with no code when the database connection drops or
// the pool cannot hand one out; knex prefixes a failed query's text and its
// bound values as "<sql> - <message>".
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
const QUERY_ONLY_FAULTS = ['read ECONNRESET'];

export function isDatabaseConnectionFault(message: string): boolean {
  return (
    DATABASE_CONNECTION_FAULTS.some(
      (fault) => message === fault || message.endsWith(` - ${fault}`)
    ) || QUERY_ONLY_FAULTS.some((fault) => message.endsWith(` - ${fault}`))
  );
}
