import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
import { IosAppLink } from '../../components/IosAppLink/IosAppLink';
import { ANONYMOUS_CARD_CAP } from '../LimitPage/LimitWall';
import { HomeExample } from './HomeExample';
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

const STEPS = ['drop', 'build', 'open'] as const;

function HomeSteps() {
  const { t } = useTranslation('homepage');
  return (
    <section className={styles.section} aria-labelledby="home-steps-title">
      <div className={styles.container}>
        <h2 id="home-steps-title" className={styles.sectionTitle}>
          {t('steps.heading')}
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((step, index) => (
            <li key={step} className={styles.step}>
              <span className={styles.stepNumber} aria-hidden="true">
                {index + 1}
              </span>
              <h3 className={styles.stepTitle}>{t(`steps.${step}.title`)}</h3>
              <p className={styles.stepBody}>{t(`steps.${step}.body`)}</p>
              {step === 'open' && (
                <IosAppLink placement="home_study_step" copy="study" />
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function HomeFinal() {
  const { t } = useTranslation('homepage');
  return (
    <section className={styles.section} aria-labelledby="home-final-title">
      <div className={`${styles.container} ${styles.final}`}>
        <div className={styles.finalText}>
          <h2 id="home-final-title" className={styles.sectionTitle}>
            {t('final.heading')}
          </h2>
          <p className={styles.sectionIntro}>
            {t('final.body', { count: ANONYMOUS_CARD_CAP })}
          </p>
        </div>
        <a href={`#${DROP_PANEL_ID}`} className={styles.primaryLink}>
          {t('final.cta')}
        </a>
      </div>
    </section>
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
        <div className={styles.heroMain}>
          <h1 id="home-hero-title" className={styles.heroTitle}>
            <span className={styles.heroLine}>{t('hero.headlineNotes')}</span>{' '}
            <span className={styles.heroLine}>{t('hero.headlineDeck')}</span>
          </h1>
          <p className={styles.heroSubtitle}>
            {t('common:home.hero.subtitle')}
          </p>
          <div id={DROP_PANEL_ID} className={styles.dropPanel} tabIndex={-1}>
            <AiGiftUploadCard signedIn={false} aiChosen={aiOn} frame="host">
              {(holdChosenFiles) => (
                <UploadForm
                  setErrorMessage={setErrorMessage}
                  aiOn={aiOn}
                  sample
                  holdChosenFiles={holdChosenFiles}
                />
              )}
            </AiGiftUploadCard>
            {aiChoiceShown && (
              <div className={styles.claudeChoice}>
                <AiChoice
                  aiOn={aiChoiceOn}
                  onChange={setAi}
                  giftHelp={giftHelp}
                />
              </div>
            )}
          </div>
        </div>
        <HomeExample />
      </section>

      <HomeFormats />
      <HomeSteps />
      <HomePlans pricesEnabled={signedOutKnown} />
      <HomeElsewhere />
      <HomeFaq />
      <HomeFinal />
      <HomeLinks />
    </div>
  );
}
