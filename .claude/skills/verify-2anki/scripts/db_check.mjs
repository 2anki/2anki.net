const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LOOPBACK_SERVER_ADDRS = new Set(['127.0.0.1', '::1']);
const PRELOAD_FLAGS = /(^|[\s"'])(-r\S*|--require|--import|--loader|--experimental-loader|--env-file)/;

export const isLocalHost = (host) =>
  typeof host === 'string' && (host.startsWith('/') || LOCAL_HOSTS.has(host));

export function nodeOptionsProblem(source, value) {
  if (value == null || !PRELOAD_FLAGS.test(value)) return null;
  return `${source} loads code into Node (${value.match(PRELOAD_FLAGS)[2]}), which runs in the server and can change its database`;
}

export const hostProblem = (host) =>
  isLocalHost(host) ? null : `pg was asked to connect to ${JSON.stringify(host)}, which is not local`;

export function connectionProblem({ host, serverAddr }) {
  const refused = hostProblem(host);
  if (refused) return refused;
  if (serverAddr == null) {
    return host.startsWith('/') ? null : `the server at ${JSON.stringify(host)} reported no address, so it is not known to be local`;
  }
  const addr = String(serverAddr).replace(/\/\d+$/, '');
  return LOOPBACK_SERVER_ADDRS.has(addr) ? null : `the database answered from ${addr}, which is not loopback`;
}
