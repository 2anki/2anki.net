import { AiChoice } from '../../components/AiChoice/AiChoice';
import { SessionCta } from '../../components/SessionCta/SessionCta';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Helmet } from 'react-helmet-async';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { isPayingUser } from '../../components/NavigationBar/helpers/getPlanLabel';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { track } from '../../lib/analytics/track';
import { fireSignupConversion } from '../../lib/analytics/googleAds';
import {
  replayPendingPurchaseConversions,
  reportPurchaseConversion,
} from '../../lib/analytics/reportPurchaseConversion';
import { markOnboarded } from '../../lib/backend/markOnboarded';
import { storePassToken } from '../../lib/anonymousPass';
import { saveValueInLocalStorage } from '../../lib/data_layer/saveValueInLocalStorage';
import {
  hasRecordedAiChoice,
  recordAiChoice,
} from '../../lib/data_layer/aiChoice';
import { useAiSwitchMarker } from '../../lib/data_layer/aiConsent';
import useQuery from '../../lib/hooks/useQuery';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import {
  aiProviderCompany,
  currentAiProviderId,
} from '../../lib/aiProvider/aiProviders';
import { AiProviderLine } from '../../components/AiProviderChange/AiProviderLine';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { useAiGift, AI_GIFT_QUERY_KEY } from '../../lib/hooks/useAiGift';
import { activeGiftBalance } from '../../components/AiGift/useAiGiftBalanceLine';
import { useSignedOutGiftHelp } from '../../components/AiChoice/useSignedOutGiftHelp';
import { hasSessionHint } from '../../lib/sessionHint';
import {
  useAiCreditsRead,
  AI_CREDITS_QUERY_KEY,
} from '../../lib/hooks/useAiCredits';
import { formatCreditPackExpiry } from '../../lib/credits/formatCreditPackExpiry';
import styles from '../../styles/shared.module.css';
import { AiCreditsReadout } from './components/AiCreditsReadout';
import { BuyCreditsButton } from '../../components/BuyCreditsButton/BuyCreditsButton';
import type { BoughtCreditsState } from '../../lib/backend/getAiCredits';
import { ExploreCard } from './components/ExploreCard/ExploreCard';
import { RecentSources } from './components/RecentSources/RecentSources';
import UploadForm from './components/UploadForm/UploadForm';
import { usesFullWidthStops } from './components/UploadForm/helpers/joinLiveSentences';
import { AiGiftUploadCard } from './components/AiGiftUploadCard/AiGiftUploadCard';
import { giftOfferOf } from '../../lib/backend/aiGift';
import {
  forgetGiftSignupOrigin,
  takeGiftSignupOrigin,
} from '../../lib/aiGift/giftSignupOrigin';
import { IosAppLink } from '../../components/IosAppLink/IosAppLink';
import { ThrowawayEmailUploadHint } from '../../components/ThrowawayEmailPhotoNotice/ThrowawayEmailPhotoNotice';
import pageStyles from './UploadPage.module.css';

const SIGNUP_FLAG_KEY = 'signup_completed_tracked';
const SIGNUP_RECENCY_MS = 10 * 60 * 1000;
const AI_FLAG_KEY = 'claude-ai-flashcards';

type AiBadgeState =
  | 'anon'
  | 'anonPreview'
  | 'free'
  | 'on'
  | 'onForPdfs'
  | 'onForPdfsGift'
  | 'off'
  | 'giftOff'
  | 'boughtTooFew';

interface Props {
  setErrorMessage: ErrorHandlerType;
}

function deriveAiBadgeState(
  isSignedIn: boolean,
  isPaying: boolean,
  isAiOn: boolean,
  localsLoaded: boolean,
  claudeOnForPdfs: boolean,
  hasGiftCredits: boolean,
  bought: BoughtCreditsState | null
): AiBadgeState {
  if (!isSignedIn) return localsLoaded ? 'anonPreview' : 'anon';
  if (!isPaying && hasGiftCredits) {
    if (isAiOn) return 'on';
    return claudeOnForPdfs ? 'onForPdfsGift' : 'giftOff';
  }
  if (!isPaying && bought === 'tooFew') return 'boughtTooFew';
  if (!isPaying && !boughtCreditsPayFor(bought)) return 'free';
  if (isAiOn) return 'on';
  if (isPaying && claudeOnForPdfs) return 'onForPdfs';
  return 'off';
}

const PROVIDER_LINE_STATES: readonly AiBadgeState[] = [
  'on',
  'onForPdfs',
  'onForPdfsGift',
  'off',
  'giftOff',
];

const PLAN_CREDIT_STATES: readonly AiBadgeState[] = ['on', 'onForPdfs', 'off'];

// A running conversion of the account's own holds its credits for a moment;
// they still pay for Claude cards, so the page offers Claude as usual.
function boughtCreditsPayFor(bought: BoughtCreditsState | null): boolean {
  return bought === 'ready' || bought === 'converting';
}

// Before user locals load, lay the badge out for the page the visitor is about
// to see, so it does not change height and push the drop zone down on arrival.
function pendingAiBadgeState(sessionHint: boolean): AiBadgeState {
  return sessionHint ? 'free' : 'anonPreview';
}

// A signed-out visitor answers the Claude question under the upload card, so
// the badge row above it stays out of the layout.
function aiBadgeClassName(held: boolean, choiceBelow: boolean): string {
  const statusRow = pageStyles.aiStatusRow;
  if (choiceBelow) return `${statusRow} ${pageStyles.badgeAbsent}`;
  if (held) return `${statusRow} ${pageStyles.heldBadge}`;
  return statusRow;
}

function AiSwitch({
  on,
  label,
  actionLabel,
  onClick,
}: Readonly<{
  on: boolean;
  label: string;
  actionLabel: string;
  onClick: () => void;
}>) {
  return (
    <button
      type="button"
      className={pageStyles.aiSwitch}
      aria-pressed={on ? 'true' : 'false'}
      aria-label={actionLabel}
      onClick={onClick}
    >
      <span
        className={on ? pageStyles.switchTrackOn : pageStyles.switchTrack}
        aria-hidden="true"
      >
        <span className={pageStyles.switchThumb} />
      </span>
      <span className={pageStyles.aiStateLabel}>{label}</span>
    </button>
  );
}

function ChevronRightIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 6l4 4-4 4" />
    </svg>
  );
}

function isFreshSignup(
  createdAt: string | null | undefined,
  onboardedAt: string | null | undefined
): boolean {
  if (createdAt == null) return false;
  if (onboardedAt != null) return false;
  const createdMs = new Date(createdAt).getTime();
  if (Number.isNaN(createdMs)) return false;
  return Date.now() - createdMs <= SIGNUP_RECENCY_MS;
}

export function UploadPage({ setErrorMessage }: Readonly<Props>) {
  useCanonicalLink(canonicalUrl('/upload'));
  const { t } = useTranslation();
  const { t: tCredits, i18n } = useTranslation('aicredits');
  const { t: tPass } = useTranslation('anonymousPass');
  const { t: tGift } = useTranslation('aiGift');
  const query = useQuery();
  const view = query.get('view');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [creditsConfirmation, setCreditsConfirmation] = useState<string | null>(
    null
  );
  const [passConfirmation, setPassConfirmation] = useState<string | null>(null);
  const [passDeckStarted, setPassDeckStarted] = useState(false);
  const [converting, setConverting] = useState(false);
  const { data: userLocals, isLoading: userLocalsLoading } = useUserLocals();
  const pageViewTracked = useRef(false);
  const signupTracked = useRef(false);
  const giftModeTracked = useRef(false);

  const isSignedIn = userLocals?.user?.id != null;
  const isPaying = isPayingUser(userLocals?.locals);
  const onThrowawayAddress =
    isSignedIn && !isPaying && userLocals?.user?.disposable_email === true;
  const gift = useAiGift(isSignedIn);
  const giftOffer = isSignedIn ? giftOfferOf(gift) : null;
  const giftCredits = giftOffer?.hasCredits === true ? giftOffer.credits : null;
  const giftAfterPlan = isSignedIn && isPaying ? gift : null;
  // The upload card carries the offer, its switch and its credits for an
  // account the gift pays for, so the AI badge row would only repeat it.
  const giftCardShown = !isPaying && giftCredits != null;
  const [aiFlag, setAiFlag] = useState(
    () => globalThis.localStorage?.getItem(AI_FLAG_KEY) === 'true'
  );

  const [aiChoiceRecorded, setAiChoiceRecorded] = useState(() =>
    hasRecordedAiChoice()
  );

  const aiProviderId = currentAiProviderId(userLocals?.aiProviders);
  const aiSwitch = useAiSwitchMarker();
  useEffect(() => {
    setAiFlag(globalThis.localStorage?.getItem(AI_FLAG_KEY) === 'true');
    setAiChoiceRecorded(hasRecordedAiChoice());
  }, [isSignedIn, aiProviderId, aiSwitch]);

  const localsLoaded = userLocals != null;
  const isAiOnWith = (boughtCreditsPay: boolean) =>
    isSignedIn
      ? (isPaying || giftCredits != null || boughtCreditsPay) && aiFlag
      : localsLoaded && aiFlag;
  const sessionHint = hasSessionHint();
  const claudeOnByDefault = isPaying
    ? userLocals?.claudeCardsByDefault === true
    : (gift?.state === 'open' || gift?.state === 'claimed') &&
      gift.claudeDefaultForPdf === true;
  const claudeOnForPdfs =
    !aiChoiceRecorded &&
    claudeOnByDefault &&
    globalThis.localStorage?.getItem('pdf-page-pairs') !== 'true';
  const badgeStateWith = (bought: BoughtCreditsState | null) =>
    userLocalsLoading
      ? pendingAiBadgeState(sessionHint)
      : deriveAiBadgeState(
          isSignedIn,
          isPaying,
          isAiOnWith(boughtCreditsPayFor(bought)),
          localsLoaded,
          claudeOnForPdfs,
          giftCredits != null,
          bought
        );
  // A signed-in account with no plan and no gift reads its credits too: the
  // server says whether bought credits pay for the next upload's Claude cards.
  const readsBoughtCredits =
    isSignedIn && !isPaying && giftCredits == null && !userLocalsLoading;
  const { credits: aiCredits, settled: creditsSettled } = useAiCreditsRead(
    readsBoughtCredits || PLAN_CREDIT_STATES.includes(badgeStateWith(null))
  );
  const bought = readsBoughtCredits ? (aiCredits?.boughtCredits ?? null) : null;
  const boughtCreditsPay = boughtCreditsPayFor(bought);
  const isAiOn = isAiOnWith(boughtCreditsPay);
  const aiBadgeState = badgeStateWith(bought);
  // Until the credits read settles, an account with no plan may hold bought
  // credits, so the badge keeps its place hidden instead of showing Upgrade.
  const holdSignedInBadge =
    (userLocalsLoading && sessionHint) ||
    (readsBoughtCredits && !creditsSettled);
  // Japanese and Chinese end a sentence with 。 and run straight into the
  // next; the other locales end it with a period and put a space between them.
  const fullWidthStops = usesFullWidthStops(i18n.resolvedLanguage ?? 'en');
  const sentenceGap = fullWidthStops ? '' : ' ';
  const sentenceEnd = fullWidthStops ? '。' : '.';
  // With no plan credits and no gift credits left, turning Claude on still
  // builds the next deck without AI, which the credits line already says.
  const outOfCredits =
    aiCredits != null &&
    aiCredits.allowance !== 0 &&
    aiCredits.credits <= 0 &&
    activeGiftBalance(giftAfterPlan, Date.now()) == null;

  const providerLineShown =
    isSignedIn &&
    !giftCardShown &&
    !holdSignedInBadge &&
    PROVIDER_LINE_STATES.includes(aiBadgeState);

  const aiChoiceOn = userLocalsLoading ? aiFlag : isAiOn;
  const signedOutGiftHelp = useSignedOutGiftHelp(
    isSignedIn ? null : gift,
    localsLoaded
  );
  const signedOutGiftOpen = typeof signedOutGiftHelp === 'string';

  const setAi = (next: boolean) => {
    saveValueInLocalStorage(AI_FLAG_KEY, String(next), null);
    if (isSignedIn) {
      recordAiChoice();
      setAiChoiceRecorded(true);
    }
    setAiFlag(next);
    track(next ? 'upload_ai_turned_on' : 'upload_ai_turned_off', {
      surface: 'upload',
    });
    if (next && signedOutGiftOpen && !giftModeTracked.current) {
      giftModeTracked.current = true;
      track('ai_mode_selected', { surface: 'upload_card', signed_in: false });
    }
  };
  const toggleAi = () => setAi(!isAiOn);

  useEffect(() => {
    if (pageViewTracked.current) return;
    pageViewTracked.current = true;
    track('upload_page_viewed');
  }, []);

  useEffect(() => {
    if (signupTracked.current) return;
    const user = userLocals?.user;
    if (user?.id == null) return;
    if (!isFreshSignup(user.created_at, user.onboarded_at)) {
      forgetGiftSignupOrigin();
      return;
    }
    signupTracked.current = true;
    void markOnboarded();
    if (globalThis.sessionStorage?.getItem(SIGNUP_FLAG_KEY) != null) {
      forgetGiftSignupOrigin();
      return;
    }
    globalThis.sessionStorage?.setItem(SIGNUP_FLAG_KEY, '1');
    const giftOrigin = takeGiftSignupOrigin();
    track('signup_completed', {
      method: 'oauth',
      ...(giftOrigin == null ? {} : { signup_origin: giftOrigin }),
    });
    fireSignupConversion();
  }, [userLocals]);

  // Captured once on mount: the effects below strip the checkout params from
  // the URL straight away, while the conversion must wait for user locals.
  const [returnedSessionId] = useState<string | null>(() => {
    const returnedFromCheckout =
      searchParams.get('from') === 'pass' ||
      searchParams.get('checkout') === 'success' ||
      searchParams.get('credits') === 'added';
    const sessionId = returnedFromCheckout
      ? searchParams.get('session_id')
      : searchParams.get('pass_session');
    return sessionId != null && sessionId.length > 0 ? sessionId : null;
  });

  const buyerId = userLocals?.user?.id;
  const buyerEmail = userLocals?.user?.email;

  useEffect(() => {
    if (userLocalsLoading) {
      return;
    }
    replayPendingPurchaseConversions(
      buyerId == null ? null : { id: buyerId, email: buyerEmail }
    );
  }, [buyerId, buyerEmail, userLocalsLoading]);

  useEffect(() => {
    if (userLocalsLoading || returnedSessionId == null) return;
    void reportPurchaseConversion(
      returnedSessionId,
      buyerId == null ? null : { id: buyerId, email: buyerEmail }
    );
  }, [returnedSessionId, buyerId, buyerEmail, userLocalsLoading]);

  useEffect(() => {
    if (userLocalsLoading) return;
    if (
      searchParams.get('from') === 'pass' ||
      searchParams.get('checkout') === 'success'
    ) {
      const next = new URLSearchParams(searchParams);
      next.delete('from');
      next.delete('checkout');
      next.delete('session_id');
      const qs = next.toString();
      navigate(qs ? `/upload/?${qs}` : '/upload/', { replace: true });
    }
  }, [searchParams, navigate, userLocalsLoading]);

  useEffect(() => {
    const passSession = searchParams.get('pass_session');
    if (passSession == null || passSession.length === 0) return;
    // Owner decision: anonymous passes live in the browser (localStorage is sanctioned for this use case)
    storePassToken(passSession);
    if (userLocalsLoading) return;
    if (userLocals != null) {
      setPassConfirmation(tPass('passActive'));
    }
    const next = new URLSearchParams(searchParams);
    next.delete('pass_session');
    const qs = next.toString();
    navigate(qs ? `/upload/?${qs}` : '/upload/', { replace: true });
  }, [searchParams, navigate, userLocalsLoading, userLocals, tPass]);

  useEffect(() => {
    if (userLocalsLoading) return;
    if (searchParams.get('credits') === 'added') {
      setCreditsConfirmation(
        tCredits('confirmation', {
          date: formatCreditPackExpiry(i18n.language),
        })
      );
      queryClient.invalidateQueries({ queryKey: AI_CREDITS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: AI_GIFT_QUERY_KEY });
      const next = new URLSearchParams(searchParams);
      next.delete('credits');
      next.delete('session_id');
      const qs = next.toString();
      navigate(qs ? `/upload/?${qs}` : '/upload/', { replace: true });
    }
  }, [
    searchParams,
    navigate,
    queryClient,
    tCredits,
    i18n.language,
    userLocalsLoading,
  ]);

  if (
    view === 'template' ||
    view === 'deck-options' ||
    view === 'card-options'
  ) {
    return <Navigate to="/card-options" replace />;
  }

  const signedInHeader = (
    <header className={styles.pageHeader}>
      <h1 className={styles.title}>{t('nav.makeFlashcards')}</h1>
    </header>
  );
  const signedOutHeader = (
    <header className={pageStyles.header}>
      <h1 className={pageStyles.title}>{t('upload.page.title')}</h1>
      <p className={pageStyles.subtitle}>{t('upload.page.subtitle')}</p>
    </header>
  );

  return (
    <div className={styles.page}>
      <Helmet>
        <title>{t('upload.page.metaTitle')}</title>
      </Helmet>
      <div className={pageStyles.column}>
        <SessionCta
          signedIn={signedInHeader}
          signedOut={signedOutHeader}
          pending={sessionHint ? signedInHeader : signedOutHeader}
        />
        {creditsConfirmation != null && (
          <div className={pageStyles.notice} role="status" aria-live="polite">
            <span>{creditsConfirmation}</span>
          </div>
        )}
        {passConfirmation != null && !passDeckStarted && (
          <div className={pageStyles.notice} role="status" aria-live="polite">
            <span>{passConfirmation}</span>
          </div>
        )}
        {onThrowawayAddress && (
          <p className={pageStyles.notice}>
            <ThrowawayEmailUploadHint />
          </p>
        )}
        <AiGiftUploadCard
          signedIn={localsLoaded ? isSignedIn : undefined}
          aiChosen={isSignedIn ? undefined : isAiOn}
          aiProviders={isSignedIn ? userLocals?.aiProviders : null}
        >
          {(holdChosenFiles) => (
            <UploadForm
              setErrorMessage={setErrorMessage}
              aiOn={isAiOn}
              onPassDeckStarted={() => setPassDeckStarted(true)}
              holdChosenFiles={holdChosenFiles}
              onConvertingChange={setConverting}
            />
          )}
        </AiGiftUploadCard>
        <div className={pageStyles.settingsRow}>
          <div className={pageStyles.settingsAi}>
            <div
              className={aiBadgeClassName(
                holdSignedInBadge,
                aiBadgeState === 'anonPreview'
              )}
              role="status"
              aria-hidden={holdSignedInBadge ? true : undefined}
              hidden={giftCardShown}
            >
              {aiBadgeState === 'on' && (
                <>
                  <AiSwitch
                    on
                    label={t('upload.page.aiOn')}
                    actionLabel={t('upload.page.turnAiOff')}
                    onClick={toggleAi}
                  />
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {t('upload.page.aiOnBody')}
                      {sentenceGap}
                    </span>
                    <Link
                      to="/card-options?returnTo=/upload#pdf-ai"
                      onClick={() => track('upload_ai_settings_link_clicked')}
                    >
                      {t('upload.page.manageInSettings')}
                    </Link>
                    <span>{sentenceEnd}</span>
                  </span>
                  <AiCreditsReadout credits={aiCredits} gift={giftAfterPlan} />
                </>
              )}
              {aiBadgeState === 'onForPdfs' && (
                <>
                  <AiSwitch
                    on
                    label={t('upload.page.aiOnForPdfs')}
                    actionLabel={t('upload.page.turnAiOff')}
                    onClick={() => setAi(false)}
                  />
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {t('upload.page.aiOnForPdfsBody')}
                      {sentenceGap}
                    </span>
                    <Link
                      to="/card-options?returnTo=/upload#pdf-ai"
                      onClick={() => track('upload_ai_settings_link_clicked')}
                    >
                      {t('upload.page.manageInSettings')}
                    </Link>
                    <span>{sentenceEnd}</span>
                  </span>
                  <AiCreditsReadout credits={aiCredits} gift={giftAfterPlan} />
                </>
              )}
              {aiBadgeState === 'onForPdfsGift' && (
                <>
                  <AiSwitch
                    on
                    label={t('upload.page.aiOnForPdfs')}
                    actionLabel={t('upload.page.turnAiOff')}
                    onClick={() => setAi(false)}
                  />
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {t('upload.page.aiOnForPdfsGiftBody')}
                      {sentenceGap}
                    </span>
                    <Link
                      to="/card-options?returnTo=/upload#pdf-ai"
                      onClick={() => track('upload_ai_settings_link_clicked')}
                    >
                      {t('upload.page.manageInSettings')}
                    </Link>
                    <span>{sentenceEnd}</span>
                  </span>
                </>
              )}
              {aiBadgeState === 'off' && (
                <>
                  <AiSwitch
                    on={false}
                    label={t('upload.page.aiOff')}
                    actionLabel={t('upload.page.turnAiOn')}
                    onClick={toggleAi}
                  />
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {t('upload.page.aiOffBody')}
                      {sentenceGap}
                    </span>
                    <span>
                      {t(
                        boughtCreditsPay
                          ? 'upload.page.aiOffBoughtCredits'
                          : 'upload.page.aiOffIncluded'
                      )}
                      {sentenceGap}
                    </span>
                    {!outOfCredits && (
                      <>
                        <button
                          type="button"
                          className={styles.aiInlineLink}
                          onClick={toggleAi}
                        >
                          {t('upload.page.turnOnClaudeCards')}
                        </button>
                        <span>
                          {sentenceEnd}
                          {sentenceGap}
                        </span>
                      </>
                    )}
                    <Link to="/card-options?returnTo=/upload">
                      {t('upload.page.manageInSettings')}
                    </Link>
                    <span>{sentenceEnd}</span>
                  </span>
                  <AiCreditsReadout credits={aiCredits} gift={giftAfterPlan} />
                </>
              )}
              {aiBadgeState === 'boughtTooFew' && aiCredits != null && (
                <>
                  <span className={pageStyles.aiStateLabel}>
                    {t('upload.page.aiOff')}
                  </span>
                  <span className={styles.aiOffBadgeBody}>
                    <span> {t('upload.page.aiOffBody')}</span>
                  </span>
                  <span
                    className={pageStyles.aiCreditsLine}
                    data-testid="ai-credits"
                  >
                    <span className={pageStyles.aiCreditsWarning}>
                      {tCredits('left', { count: aiCredits.credits })}
                      {sentenceGap}
                      {tCredits('tooFewForUpload')}
                    </span>{' '}
                    <BuyCreditsButton
                      source="credits_badge"
                      variant="link"
                      compact
                    />
                  </span>
                </>
              )}
              {aiBadgeState === 'free' && (
                <>
                  <span className={pageStyles.aiStateLabel}>
                    {t('upload.page.aiOff')}
                  </span>
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {t('upload.page.aiOffBody')}
                      {sentenceGap}
                    </span>
                    <Link
                      to="/pricing/"
                      onClick={() => track('upload_ai_free_badge_clicked')}
                    >
                      {t('upload.page.upgradeClaude')}
                    </Link>
                    <span>
                      {sentenceEnd}
                      {sentenceGap}
                    </span>
                    <Link to="/card-options?returnTo=/upload">
                      {t('upload.page.manageInSettings')}
                    </Link>
                    <span>{sentenceEnd}</span>
                  </span>
                </>
              )}
              {aiBadgeState === 'anon' && (
                <span className={styles.aiOffBadgeBody}>
                  <span>{t('upload.page.aiAnonIntro')} </span>
                  <Link
                    to="/login?redirect=/card-options"
                    onClick={() => track('upload_ai_anon_badge_clicked')}
                  >
                    {t('upload.page.signInToTurnOn')}
                  </Link>
                  <span>{sentenceEnd}</span>
                </span>
              )}
              {aiBadgeState === 'giftOff' && giftCredits != null && (
                <>
                  <AiSwitch
                    on={false}
                    label={t('upload.page.aiOff')}
                    actionLabel={t('upload.page.turnAiOn')}
                    onClick={toggleAi}
                  />
                  <span className={styles.aiOffBadgeBody}>
                    <span>
                      {' '}
                      {tGift('claimed', { count: giftCredits })}
                      {sentenceGap}
                    </span>
                    <button
                      type="button"
                      className={styles.aiInlineLink}
                      onClick={toggleAi}
                    >
                      {t('upload.page.turnOnClaudeCards')}
                    </button>
                    <span>{sentenceEnd}</span>
                  </span>
                </>
              )}
              {(aiBadgeState === 'on' || aiBadgeState === 'onForPdfsGift') &&
                giftCredits != null &&
                !isPaying && (
                  <span className={styles.aiOffBadgeBody}>
                    {tGift('claimed', { count: giftCredits })}
                  </span>
                )}
            </div>
            {providerLineShown && (
              <AiProviderLine
                aiProviders={userLocals?.aiProviders}
                aiOn={aiBadgeState === 'on'}
                disabled={converting}
              />
            )}
            {aiBadgeState === 'anonPreview' && (
              <div className={pageStyles.claudeChoice}>
                <AiChoice
                  aiOn={aiChoiceOn}
                  onChange={setAi}
                  giftHelp={signedOutGiftHelp}
                  providerName={aiProviderCompany(
                    userLocals?.aiProviders?.chosen
                  )}
                />
              </div>
            )}
          </div>
          <Link to="/card-options" className={pageStyles.cardOptionsLink}>
            {t('home.hero.cardOptions')}
            <ChevronRightIcon />
          </Link>
        </div>
        <p className={pageStyles.linkRow}>
          <span>
            <span>{t('upload.page.comingFromNotion')}</span>{' '}
            <a href="/documentation/start-here/upload-a-file/">
              {t('upload.page.howToExport')}
            </a>
          </span>
        </p>
        {isSignedIn && <RecentSources />}
        <section className={pageStyles.howItWorks}>
          <h2 className={pageStyles.sectionHeading}>
            {t('upload.page.howItWorks')}
          </h2>
          <ol className={pageStyles.steps} role="list">
            <li className={pageStyles.step}>
              <span className={pageStyles.stepNumber} aria-hidden="true">
                1
              </span>
              <p className={pageStyles.stepTitle}>
                {t('upload.page.step1Title')}
              </p>
              <p className={pageStyles.stepBody}>
                {t('upload.page.step1Body')}
              </p>
            </li>
            <li className={pageStyles.step}>
              <span className={pageStyles.stepNumber} aria-hidden="true">
                2
              </span>
              <p className={pageStyles.stepTitle}>
                {t('upload.page.step2Title')}
              </p>
              <p className={pageStyles.stepBody}>
                {t('upload.page.step2Body')}
              </p>
            </li>
            <li className={pageStyles.step}>
              <span className={pageStyles.stepNumber} aria-hidden="true">
                3
              </span>
              <p className={pageStyles.stepTitle}>
                {t('upload.page.step3Title')}
              </p>
              <p className={pageStyles.stepBody}>
                {t('upload.page.step3Body')}
              </p>
              <IosAppLink placement="upload_study_step" copy="study" />
            </li>
          </ol>
        </section>
        <ExploreCard />
        <section
          className={pageStyles.contactNudge}
          aria-label={t('upload.page.contactAria')}
        >
          <p>
            {t('upload.page.contactPrefix')}{' '}
            <Link to="/contact/">{t('upload.page.tellUs')}</Link>{' '}
            {t('upload.page.orEmail')}{' '}
            <a href="mailto:support@2anki.net">support@2anki.net</a>.
          </p>
        </section>
      </div>
    </div>
  );
}
