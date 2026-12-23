import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import UploadForm from '../UploadPage/components/UploadForm/UploadForm';
import { AiGiftUploadCard } from '../UploadPage/components/AiGiftUploadCard/AiGiftUploadCard';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { useSettingsCardsOptions } from '../../components/modals/SettingsModal/useSettingsCardsOptions';
import { track } from '../../lib/analytics/track';
import { landingViewProps } from '../../lib/adClick';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { useAiGift } from '../../lib/hooks/useAiGift';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { hasSessionHint } from '../../lib/sessionHint';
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

const AI_FLAG_KEY = 'claude-ai-flashcards';
const AI_CHOICE_SURFACE = '/';
const DROP_PANEL_ID = 'home-drop';

interface HomePageProps {
  setErrorMessage: ErrorHandlerType;
  isLoggedIn: boolean;
}

function HeroArrow({ children }: Readonly<{ children?: ReactNode }>) {
  return (
    <span className={styles.heroArrow}>
      <svg
        aria-hidden="true"
        viewBox="0 0 180 48"
        fill="none"
        focusable="false"
      >
        <path
          d="M2 24h171M151 3l22 21-22 21"
          stroke="currentColor"
          strokeWidth="5"
          strokeLinejoin="round"
        />
      </svg>
      <span className={styles.srOnly}>{children}</span>
    </span>
  );
}

export function HomePage({
  setErrorMessage,
  isLoggedIn,
}: Readonly<HomePageProps>) {
  useSettingsCardsOptions(null);
  useCanonicalLink(canonicalUrl('/'));
  const { t } = useTranslation(['homepage', 'common']);
  const landingViewedRef = useRef(false);
  const giftModeTracked = useRef(false);
  const { data: userLocals, isLoading: userLocalsLoading } = useUserLocals();
  const localsLoaded = userLocals != null;
  const signedOutKnown = localsLoaded && userLocals.user?.id == null;
  const gift = useAiGift(false);
  const [aiFlag, setAiFlag] = useState(
    () => globalThis.localStorage?.getItem(AI_FLAG_KEY) === 'true'
  );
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
      <section className={styles.hero} aria-labelledby="home-hero-title">
        <div className={styles.heroHeader}>
          <h1 id="home-hero-title" className={styles.heroTitle}>
            <Trans
              t={t}
              i18nKey="hero.title"
              components={{
                notes: <span />,
                arrow: <HeroArrow />,
                result: <span />,
              }}
            />
          </h1>
          <p className={styles.heroSubtitle}>
            {t('common:home.hero.subtitle')}
          </p>
        </div>
        <div id={DROP_PANEL_ID} className={styles.dropPanel} tabIndex={-1}>
          <AiGiftUploadCard signedIn={false} aiChosen={aiOn} frame="host">
            {(holdChosenFiles) => (
              <UploadForm
                setErrorMessage={setErrorMessage}
                aiOn={aiOn}
                sample
                holdChosenFiles={holdChosenFiles}
                zoneLayout="bar"
              />
            )}
          </AiGiftUploadCard>
          <div className={styles.claudeChoice}>
            {aiChoiceShown && (
              <AiChoice
                aiOn={aiChoiceOn}
                onChange={setAi}
                giftHelp={giftHelp}
              />
            )}
          </div>
        </div>
        <HomeDemo />
      </section>
      <div className={styles.reference}>
        <div className={`${styles.container} ${styles.referenceGrid}`}>
          <HomeFormats />
          <HomePlans pricesEnabled={signedOutKnown} />
        </div>
      </div>
      <div className={`${styles.container} ${styles.more}`}>
        <HomeElsewhere />
        <HomeFaq />
      </div>
      <HomeLinks />
    </div>
  );
}
