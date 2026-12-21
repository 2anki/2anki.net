import { KnownEvent } from '../../types/AnalyticsEvents';
import { getEventsSink } from './eventsSinkInstance';

const PII_KEY_PATTERN = /email|token|password|filename|content|title/i;
const PROPS_MAX_BYTES = 1024;
const CLICK_ID_MAX_LENGTH = 100;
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

function withShortClickIds(props: Record<string, unknown>) {
  const shortened = { ...props };
  for (const key of CLICK_ID_KEYS) {
    const value = shortened[key];
    if (typeof value === 'string') {
      shortened[key] = value.slice(0, CLICK_ID_MAX_LENGTH);
    }
  }
  return shortened;
}

function fitsProps(props: Record<string, unknown>): boolean {
  return JSON.stringify(props).length <= PROPS_MAX_BYTES;
}

// A paid purchase must reach the funnel and the Google Ads feed, so an
// oversized checkout_completed sheds the campaign tags first and cuts click
// ids only if that is not enough.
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
  if (fitsProps(withoutTags)) {
    return withoutTags;
  }
  const shortened = withShortClickIds(withoutTags);
  return fitsProps(shortened) ? shortened : null;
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
