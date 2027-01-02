export const ORDER_SOURCE_PROP = 'order_source';
export const ORDER_SOURCE_STRIPE_WEBHOOK = 'stripe_webhook';

// Marks an events row a scheduled job or dedup wrote for itself. Bookkeeping
// that reads `events` trusts marked rows so a client-posted row cannot stand
// in for one.
export const SERVER_MARKER_PROP = 'server_marker';

export function withServerMarker<T extends Record<string, unknown>>(
  props: T
): T & { server_marker: true } {
  return { ...props, server_marker: true };
}

// Props a trusted server path may set but a client-submitted event must never
// carry. The /api/events/track ingest drops these so a client cannot forge a
// server-verified purchase into a report that trusts them (the Google Ads
// offline-conversion feed only counts rows the Stripe webhook marked).
export const SERVER_ONLY_EVENT_PROP_KEYS: ReadonlySet<string> = new Set([
  ORDER_SOURCE_PROP,
  SERVER_MARKER_PROP,
]);

// Event names only the server writes, straight to the events sink; no web or
// native client emits them, and the /api/events/track ingest drops them. A forged job record (email_batch_sent,
// inactive_users_deleted, the tripwire check) would skip a scheduled run, a
// forged dedup record (ai_spend_alert_sent, ai_credits_exhausted, the tripwire
// alert) would silence an alert, forged conversion outcomes or upload starts
// would skew the rates the tripwire and the ops funnel read, and a forged MCP
// tool call would count as activity that keeps an account from inactivity
// deletion, a forged usage record would change an account's AI credits, and
// a forged connector arrival or wall split exposure would move that test's read,
// a forged connector connection would count an assistant that never
// connected, and a forged checkout would count a sale or a paid funnel step
// that Stripe never confirmed, and a forged checkout expiry would count an
// abandoned checkout or a recovery email that never happened.
export const SERVER_ONLY_EVENT_NAMES: ReadonlySet<string> = new Set([
  'metric_tripwire_checked',
  'metric_tripwire_alert_sent',
  'weekly_ops_email_sent',
  'conversion_succeeded',
  'conversion_failed',
  'upload_started',
  'upload_ai_default_applied',
  'email_batch_sent',
  'inactive_users_deleted',
  'ai_spend_alert_sent',
  'ai_credits_exhausted',
  'ai_usage_recorded',
  'zip_photo_read_reserved',
  'mcp_tool_called',
  'mcp_tool_result',
  'mcp_connection_completed',
  'connector_link_arrived',
  'signed_in_wall_split_exposed',
  'checkout_completed',
  'checkout_expired',
]);
