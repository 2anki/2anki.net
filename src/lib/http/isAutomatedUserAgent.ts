import { isBotUserAgent } from './isBotUserAgent';

const HEADLESS_USER_AGENT_PATTERN =
  /headlesschrome|phantomjs|chrome-lighthouse/i;

export function isAutomatedUserAgent(
  userAgent: string | null | undefined
): boolean {
  if (userAgent == null) return false;
  return (
    isBotUserAgent(userAgent) || HEADLESS_USER_AGENT_PATTERN.test(userAgent)
  );
}
