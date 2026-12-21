import { KnownEvent } from '../../types/AnalyticsEvents';
import { getEventsSink } from './eventsSinkInstance';

const PII_KEY_PATTERN = /email|token|password|filename|content|title/i;
const PROPS_MAX_BYTES = 1024;
const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid'] as const;
const CAMPAIGN_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

export interface TrackOptions {
  userId?: number | null;
  anonymousId?: string | null;
  anonymousPassId?: number | null;
  props?: Record<string, unknown>;
}

function stripPiiKeys(props: Record<string, unknown>): Record<string, unknown> {
  const stripped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!PII_KEY_PATTERN.test(key)) {
      stripped[key] = value;
    }
  }
  return stripped;
}

function withoutCampaign(props: Record<string, unknown>) {
  const kept = { ...props };
  for (const key of CAMPAIGN_KEYS) {
    delete kept[key];
  }
  return kept;
}

function withFirstClickIdOnly(props: Record<string, unknown>) {
  const kept = { ...props };
  const firstPresent = CLICK_ID_KEYS.find((key) => kept[key] != null);
  for (const key of CLICK_ID_KEYS) {
    if (key !== firstPresent) {
      delete kept[key];
    }
  }
  return kept;
}

function fitsProps(props: Record<string, unknown>): boolean {
  return JSON.stringify(props).length <= PROPS_MAX_BYTES;
}

function warnIfShrunk(
  name: KnownEvent,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  step: string
) {
  if (Object.keys(after).length < Object.keys(before).length) {
    console.warn(
      `[events] "${name}" props over ${PROPS_MAX_BYTES} bytes: ${step}`
    );
  }
}

// A paid purchase must reach the funnel and the Google Ads feed, so an
// oversized checkout_completed sheds the campaign tags first, then keeps only
// the first click id whole. A cut id would never match a Google click.
function fitAttribution(
  name: KnownEvent,
  props: Record<string, unknown>
): Record<string, unknown> | null {
  if (fitsProps(props)) {
    return props;
  }
  if (name !== 'checkout_completed') {
    return null;
  }
  const withoutTags = withoutCampaign(props);
  warnIfShrunk(name, props, withoutTags, 'dropped utm tags');
  if (fitsProps(withoutTags)) {
    return withoutTags;
  }
  const oneClickId = withFirstClickIdOnly(withoutTags);
  warnIfShrunk(name, withoutTags, oneClickId, 'dropped extra click ids');
  return fitsProps(oneClickId) ? oneClickId : null;
}

export function track(name: KnownEvent, options: TrackOptions = {}): void {
  const { userId, anonymousId, anonymousPassId, props = {} } = options;
  const safeProps = fitAttribution(name, stripPiiKeys(props));
  if (safeProps == null) {
    console.error(
      `[events] dropping event "${name}": props exceed ${PROPS_MAX_BYTES} bytes`
    );
    return;
  }
  getEventsSink().record({
    name,
    user_id: userId ?? null,
    anonymous_id: anonymousId ?? null,
    anonymous_pass_id: anonymousPassId ?? null,
    props: safeProps,
    created_at: new Date(),
  });
}
