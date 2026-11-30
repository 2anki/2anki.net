import { useTranslation } from 'react-i18next';
import { getStoredPassToken } from '../../lib/anonymousPass';
import type { AiGiftStatus } from '../../lib/backend/aiGift';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { formatGiftDay } from '../AiGift/formatGiftDate';

// The free AI credits gift's line under the signed-out Claude checkbox: null
// until both the session and the gift status are known, so the gift wording
// never shows before the server says the offer is open for this visitor.
export function useSignedOutGiftHelp(
  gift: AiGiftStatus | null,
  localsLoaded: boolean
): string | null | undefined {
  const { t } = useTranslation('aiGift');
  const language = useAppLanguage();
  if (!localsLoaded || gift == null) return null;
  if (gift.state !== 'open' || getStoredPassToken() != null) return undefined;
  return t('uploadChoiceHelp', {
    count: gift.credits,
    date: formatGiftDay(gift.endsAt, language),
  });
}
