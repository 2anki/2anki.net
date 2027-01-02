import { useEffect, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import UploadForm from '../UploadPage/components/UploadForm/UploadForm';
import { AiGiftUploadCard } from '../UploadPage/components/AiGiftUploadCard/AiGiftUploadCard';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { useSettingsCardsOptions } from '../../components/modals/SettingsModal/useSettingsCardsOptions';
import { track } from '../../lib/analytics/track';
import { landingViewProps } from '../../lib/adClick';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { aiProviderCompany } from '../../lib/aiProvider/aiProviders';
import { useAiGift } from '../../lib/hooks/useAiGift';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { hasSessionHint } from '../../lib/sessionHint';
import {
  AI_FLAG_KEY,
  storedCardSetting,
  useAiSwitchMarker,
} from '../../lib/data_layer/aiConsent';
import { saveValueInLocalStorage } from '../../lib/data_layer/saveValueInLocalStorage';
import { AiChoice } from '../../components/AiChoice/AiChoice';
import { useSignedOutGiftHelp } from '../../components/AiChoice/useSignedOutGiftHelp';
import { HomeDemo } from './HomeDemo';
import { HomeFormats } from './HomeFormats';
import { HomePlans } from './HomePlans';
import { HomeElsewhere } from './HomeElsewhere';
import { HomeFaq } from './HomeFaq';
import { HomeLinks } from './HomeLinks';
import styles from './HomePage.module.css';

const AI_CHOICE_SURFACE = '/';
const DROP_PANEL_ID = 'home-drop';

interface HomePageProps {
  setErrorMessage: ErrorHandlerType;
  isLoggedIn: boolean;
}

export function HomePage({
  setErrorMessage,
  isLoggedIn,
}: Readonly<HomePageProps>) {
  useSettingsCardsOptions(null);
  useCanonicalLink(canonicalUrl('/'));
  const { t } = useTranslation('homepage');
  const landingViewedRef = useRef(false);
  const giftModeTracked = useRef(false);
  const { data: userLocals, isLoading: userLocalsLoading } = useUserLocals();
  const localsLoaded = userLocals != null;
  const signedOutKnown = localsLoaded && userLocals.user?.id == null;
  const gift = useAiGift(false);
  const [notesTarget, setNotesTarget] = useState<HTMLElement | null>(null);
  const [aiFlag, setAiFlag] = useState(
    () => storedCardSetting(AI_FLAG_KEY) === 'true'
  );
  const aiSwitch = useAiSwitchMarker();
  useEffect(() => {
    setAiFlag(storedCardSetting(AI_FLAG_KEY) === 'true');
  }, [aiSwitch]);
  const aiOn = localsLoaded && aiFlag;
  const aiChoiceOn = userLocalsLoading ? aiFlag : aiOn;
  const aiChoiceShown = userLocalsLoading ? !hasSessionHint() : localsLoaded;
  const giftHelp = useSignedOutGiftHelp(gift, localsLoaded);

  const setAi = (next: boolean) => {
    saveValueInLocalStorage(AI_FLAG_KEY, String(next), null);
    setAiFlag(next);
    track(next ? 'upload_ai_turned_on' : 'upload_ai_turned_off', {
      surface: AI_CHOICE_SURFACE,
    });
    if (next && typeof giftHelp === 'string' && !giftModeTracked.current) {
      giftModeTracked.current = true;
      track('ai_mode_selected', { surface: 'upload_card', signed_in: false });
    }
  };

  useEffect(() => {
    if (isLoggedIn || landingViewedRef.current) return;
    landingViewedRef.current = true;
    track('landing_page_viewed', landingViewProps('/'));
  }, [isLoggedIn]);

  if (isLoggedIn) {
    return <Navigate to="/upload/" replace />;
  }

  return (
    <div className={styles.page}>
      <div className={styles.hero}>
        <div className={`${styles.container} ${styles.heroInner}`}>
          <div className={styles.top}>
            <h1 id="home-hero-title" className={styles.heroTitle}>
              <Trans
                t={t}
                i18nKey="hero.title"
                components={{ accent: <span className={styles.accent} /> }}
              />
            </h1>
            <div id={DROP_PANEL_ID} className={styles.dropPanel} tabIndex={-1}>
              <AiGiftUploadCard signedIn={false} aiChosen={aiOn} frame="host">
                {(holdChosenFiles, formHidden) => (
                  <UploadForm
                    setErrorMessage={setErrorMessage}
                    aiOn={aiOn}
                    sample
                    holdChosenFiles={holdChosenFiles}
                    idleNotesTarget={formHidden ? null : notesTarget}
                  />
                )}
              </AiGiftUploadCard>
            </div>
          </div>
          <HomeDemo />
          <div className={styles.strip} data-testid="home-strip">
            <div ref={setNotesTarget} className={styles.notes} />
            <div className={styles.claudeChoice}>
              {aiChoiceShown && (
                <AiChoice
                  aiOn={aiChoiceOn}
                  onChange={setAi}
                  giftHelp={giftHelp}
                  providerName={aiProviderCompany(
                    userLocals?.aiProviders?.chosen
                  )}
                />
              )}
            </div>
          </div>
        </div>
      </div>
      <div className={`${styles.container} ${styles.below}`}>
        <HomeFormats />
        <div className={styles.information}>
          <HomePlans pricesEnabled={signedOutKnown} />
          <HomeElsewhere />
        </div>
        <HomeFaq
          providerName={aiProviderCompany(userLocals?.aiProviders?.chosen)}
        />
      </div>
      <HomeLinks />
    </div>
  );
}
