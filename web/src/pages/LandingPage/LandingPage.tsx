import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Helmet } from 'react-helmet-async';
import { Trans, useTranslation } from 'react-i18next';
import UploadForm from '../UploadPage/components/UploadForm/UploadForm';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { track } from '../../lib/analytics/track';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { SIGNED_OUT_AI_PROVIDER_COMPANY } from '../../lib/aiProvider/aiProviders';
import { hasSessionHint } from '../../lib/sessionHint';
import {
  AI_FLAG_KEY,
  storedCardSetting,
  useAiSwitchMarker,
} from '../../lib/data_layer/aiConsent';
import { saveValueInLocalStorage } from '../../lib/data_layer/saveValueInLocalStorage';
import { landingViewProps } from '../../lib/adClick';
import { persistSignupOrigin } from '../../lib/signupOrigin';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { useOgUrlMeta } from '../../lib/seo/useOgUrlMeta';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { usePassPrices } from '../../lib/hooks/usePassPrices';
import { TrustNote } from '../../components/TrustNote/TrustNote';
import { LandingPassPrices } from '../../components/LandingPassPrices/LandingPassPrices';
import { AiChoice } from '../../components/AiChoice/AiChoice';
import {
  ExampleCard,
  type ExampleCardContent,
} from '../../components/ExampleCard/ExampleCard';
import styles from './LandingPage.module.css';
import sharedStyles from '../../styles/shared.module.css';
import type { LandingCopy } from './types';
import { buildFaqJsonLd } from './landingJsonLd';
import { pageKeyFromPathname } from './pageKeyFromPathname';
import { FreeLimitsLine, FreeLimitsSection } from './FreeLimits';
import {
  DEFAULT_LANDING_FORMATS,
  DEFAULT_LANDING_STEPS,
} from './landingDefaults';

interface LandingPageProps {
  copy: LandingCopy;
  setErrorMessage: ErrorHandlerType;
  heroSlot?: ReactNode;
}

const STEP_KEYS = ['dropFile', 'buildsDeck', 'openInAnki'] as const;

const STEP_FALLBACK: Record<
  (typeof STEP_KEYS)[number],
  { title: string; body: string }
> = {
  dropFile: DEFAULT_LANDING_STEPS[0],
  buildsDeck: DEFAULT_LANDING_STEPS[1],
  openInAnki: DEFAULT_LANDING_STEPS[2],
};

const FORMATS = DEFAULT_LANDING_FORMATS;

function heroClassName(withTool: boolean): string {
  return withTool ? `${styles.hero} ${styles.heroWithTool}` : styles.hero;
}

interface HeroActionProps {
  heroSlot?: ReactNode;
  ctaHref?: string;
  ctaLabel?: string;
  ctaLanguage: string;
  setErrorMessage: ErrorHandlerType;
  registerHref: string;
  dayPassPrice: string;
  sample: boolean;
  showAiChoice: boolean;
  aiOn: boolean;
  uploadAiOn: boolean;
  onChooseAi: (next: boolean) => void;
}

function HeroAction({
  heroSlot,
  ctaHref,
  ctaLabel,
  ctaLanguage,
  setErrorMessage,
  registerHref,
  dayPassPrice,
  sample,
  showAiChoice,
  aiOn,
  uploadAiOn,
  onChooseAi,
}: Readonly<HeroActionProps>) {
  const { t } = useTranslation('landing');
  if (heroSlot != null) {
    return <div className={styles.uploadWrapper}>{heroSlot}</div>;
  }
  if (ctaHref != null) {
    return (
      <div className={styles.uploadWrapper}>
        <a
          href={ctaHref}
          className={`${sharedStyles.btnPrimary} ${styles.ctaButton}`}
          lang={ctaLanguage}
        >
          {ctaLabel}
        </a>
        <p className={styles.limitsLine}>
          {t('hero.freeQuota', {
            defaultValue: 'Free for up to 1000 notes per import',
          })}
        </p>
      </div>
    );
  }
  return (
    <>
      {showAiChoice && (
        <AiChoice
          aiOn={aiOn}
          onChange={onChooseAi}
          providerName={SIGNED_OUT_AI_PROVIDER_COMPANY}
        />
      )}
      <div className={styles.uploadWrapper}>
        <UploadForm
          setErrorMessage={setErrorMessage}
          sample={sample}
          aiOn={uploadAiOn}
        />
      </div>
      <FreeLimitsLine registerHref={registerHref} dayPassPrice={dayPassPrice} />
    </>
  );
}

function LandingPage({
  copy,
  setErrorMessage,
  heroSlot,
}: Readonly<LandingPageProps>) {
  const { t, i18n } = useTranslation('landing');
  const appLanguage = useAppLanguage();
  const copyLanguage = copy.htmlLang ?? 'en';
  const languageOfKey = (key: string) =>
    i18n.getResource(appLanguage, 'landing', key) == null
      ? copyLanguage
      : appLanguage;
  const pageText = (key: string, fallback: string) =>
    i18n.exists(key, { ns: 'landing' }) ? t(key) : fallback;
  const { data: userLocals, isLoading: userLocalsLoading } = useUserLocals();
  const isSignedIn = userLocals?.user?.id != null;
  // Shown before locals load for a visitor with no session, so the choice is
  // in place on first paint instead of pushing the drop zone down on arrival.
  const showAiChoice = userLocalsLoading
    ? !hasSessionHint()
    : !isSignedIn && userLocals != null;
  const [aiOn, setAiOn] = useState(
    () => storedCardSetting(AI_FLAG_KEY) === 'true'
  );
  const aiSwitch = useAiSwitchMarker();
  useEffect(() => {
    setAiOn(storedCardSetting(AI_FLAG_KEY) === 'true');
  }, [aiSwitch]);
  const uploadAiOn = !userLocalsLoading && showAiChoice && aiOn;
  const chooseAi = (next: boolean) => {
    if (next === aiOn) return;
    saveValueInLocalStorage(AI_FLAG_KEY, String(next), null);
    setAiOn(next);
    track(next ? 'upload_ai_turned_on' : 'upload_ai_turned_off', {
      surface: copy.pathname,
    });
  };
  const landingViewedRef = useRef(false);
  useEffect(() => {
    persistSignupOrigin(copy.pathname, globalThis.sessionStorage ?? null);
  }, [copy.pathname]);

  useEffect(() => {
    if (landingViewedRef.current) return;
    landingViewedRef.current = true;
    track('landing_page_viewed', landingViewProps(copy.pathname));
  }, [copy.pathname]);

  const pageUrl = canonicalUrl(copy.pathname);
  const canonical = canonicalUrl(copy.canonicalPathname ?? copy.pathname);
  useCanonicalLink(canonical);
  useOgUrlMeta(pageUrl);
  const registerHref = `/register?source=${encodeURIComponent(copy.pathname)}`;
  const pageKey = pageKeyFromPathname(copy.pathname);

  const exampleKey = `pages.${pageKey}.example`;
  const example: ExampleCardContent | undefined = i18n.exists(
    `${exampleKey}.front`,
    { ns: 'landing' }
  )
    ? {
        deck: t(`${exampleKey}.deck`),
        noteType: t(`${exampleKey}.noteType`),
        front: t(`${exampleKey}.front`),
        back: t(`${exampleKey}.back`),
        extra: t(`${exampleKey}.extra`),
      }
    : undefined;

  const pageKeyPrefix = `pages.${pageKey}`;
  const ctaLabelKey = `${pageKeyPrefix}.ctaLabel`;
  const whatComesAcrossHeadingKey = `${pageKeyPrefix}.whatComesAcrossHeading`;
  const whatComesAcrossHeading =
    copy.whatComesAcrossHeading == null
      ? t('sections.whatYouGet', {
          defaultValue: 'What you actually get in Anki',
        })
      : pageText(whatComesAcrossHeadingKey, copy.whatComesAcrossHeading);
  const whatComesAcrossHeadingLang =
    copy.whatComesAcrossHeading == null
      ? undefined
      : languageOfKey(whatComesAcrossHeadingKey);

  const faqJsonLd = buildFaqJsonLd(copy.faqs);
  const passPrices = usePassPrices();

  const isUploadHero = heroSlot == null && copy.ctaHref == null;

  return (
    <div className={styles.landing} lang={appLanguage}>
      <Helmet>
        <title>{copy.title}</title>
        <meta name="description" content={copy.description} />
        <meta property="og:title" content={copy.title} />
        <meta property="og:description" content={copy.description} />
        <meta property="og:type" content="website" />
        <meta name="twitter:title" content={copy.title} />
        <meta name="twitter:description" content={copy.description} />
        {faqJsonLd != null && (
          <script type="application/ld+json">{faqJsonLd}</script>
        )}
      </Helmet>

      <section id="upload" className={heroClassName(heroSlot != null)}>
        <div className={styles.heroGrid}>
          <div className={styles.heroMain}>
            <h1
              className={styles.heroTitle}
              lang={languageOfKey(`pages.${pageKey}.h1`)}
            >
              {t(`pages.${pageKey}.h1`, { defaultValue: copy.h1 })}
            </h1>
            <p
              className={styles.heroSubhead}
              lang={languageOfKey(`pages.${pageKey}.subhead`)}
            >
              {t(`pages.${pageKey}.subhead`, { defaultValue: copy.subhead })}
            </p>
            {copy.galleryBadge === true && (
              <p className={styles.galleryNote}>
                <Trans
                  t={t}
                  i18nKey="badges.notionGallery"
                  defaults="Listed in the <galleryLink>Notion Integration Gallery</galleryLink>."
                  components={{
                    galleryLink: (
                      <a
                        href="https://www.notion.com/connections/2anki"
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    ),
                  }}
                />
              </p>
            )}
            <HeroAction
              heroSlot={heroSlot}
              ctaHref={copy.ctaHref}
              ctaLabel={
                copy.ctaLabel == null
                  ? undefined
                  : pageText(ctaLabelKey, copy.ctaLabel)
              }
              ctaLanguage={languageOfKey(ctaLabelKey)}
              setErrorMessage={setErrorMessage}
              registerHref={registerHref}
              dayPassPrice={passPrices['24h']}
              sample={copy.homeHero === true}
              showAiChoice={showAiChoice}
              aiOn={aiOn}
              uploadAiOn={uploadAiOn}
              onChooseAi={chooseAi}
            />
            {copy.homeHero === true && <TrustNote />}
            <LandingPassPrices centered={copy.homeHero === true} />
          </div>
          <div className={styles.heroExample}>
            <ExampleCard content={example} />
          </div>
        </div>
      </section>

      <section className={styles.band}>
        <div className={styles.container}>
          <h2 className={styles.sectionHeading}>
            {t('sections.howItWorks', { defaultValue: 'How it works' })}
          </h2>
          <ol className={styles.steps}>
            {copy.steps != null
              ? copy.steps.map((step, idx) => (
                  <li
                    key={step.title}
                    className={styles.step}
                    lang={languageOfKey(`pages.${pageKey}.steps.${idx}.title`)}
                  >
                    <span className={styles.stepNumber}>{idx + 1}</span>
                    <p className={styles.stepTitle}>
                      {t(`pages.${pageKey}.steps.${idx}.title`, {
                        defaultValue: step.title,
                      })}
                    </p>
                    <p className={styles.stepBody}>
                      {t(`pages.${pageKey}.steps.${idx}.body`, {
                        defaultValue: step.body,
                      })}
                    </p>
                  </li>
                ))
              : STEP_KEYS.map((key, idx) => (
                  <li key={key} className={styles.step}>
                    <span className={styles.stepNumber}>{idx + 1}</span>
                    <p className={styles.stepTitle}>
                      {t(`steps.${key}.title`, {
                        defaultValue: STEP_FALLBACK[key].title,
                      })}
                    </p>
                    <p className={styles.stepBody}>
                      {t(`steps.${key}.body`, {
                        defaultValue: STEP_FALLBACK[key].body,
                      })}
                    </p>
                  </li>
                ))}
          </ol>
          <h2 className={styles.subHeading}>
            {t('sections.supportedFormats', {
              defaultValue: 'Supported formats',
            })}
          </h2>
          <ul className={styles.formatsList}>
            {copy.formats == null
              ? FORMATS.map((format) => (
                  <li key={format} className={styles.formatItem}>
                    {format}
                  </li>
                ))
              : copy.formats.map((format, idx) => (
                  <li
                    key={format}
                    className={styles.formatItem}
                    lang={languageOfKey(`${pageKeyPrefix}.formats.${idx}`)}
                  >
                    {pageText(`${pageKeyPrefix}.formats.${idx}`, format)}
                  </li>
                ))}
          </ul>
        </div>
      </section>

      {copy.whatComesAcross != null && (
        <section className={styles.section}>
          <div className={styles.container}>
            <h2
              className={styles.sectionHeading}
              lang={whatComesAcrossHeadingLang}
            >
              {whatComesAcrossHeading}
            </h2>
            <dl className={styles.proofList}>
              {copy.whatComesAcross.map((item, idx) => {
                const itemKey = `${pageKeyPrefix}.whatComesAcross.${idx}`;
                return (
                  <div
                    key={item.title}
                    className={styles.proofItem}
                    lang={languageOfKey(`${itemKey}.title`)}
                  >
                    <dt className={styles.proofTitle}>
                      {pageText(`${itemKey}.title`, item.title)}
                    </dt>
                    <dd className={styles.proofBody}>
                      {pageText(`${itemKey}.body`, item.body)}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        </section>
      )}

      {isUploadHero && <FreeLimitsSection />}

      <section className={styles.section}>
        <div className={styles.container}>
          <h2 className={styles.sectionHeading}>
            {t('sections.commonQuestions', {
              defaultValue: 'Common questions',
            })}
          </h2>
          <dl className={styles.faqList}>
            {copy.faqs.map((faq, idx) => {
              const faqKey = `${pageKeyPrefix}.faqs.${idx}`;
              return (
                <div
                  key={faq.q}
                  className={styles.faqItem}
                  lang={languageOfKey(`${faqKey}.q`)}
                >
                  <dt className={styles.faqQuestion}>
                    {pageText(`${faqKey}.q`, faq.q)}
                  </dt>
                  <dd className={styles.faqAnswer}>
                    {pageText(`${faqKey}.a`, faq.a)}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      </section>

      <section className={styles.closing}>
        <div className={styles.container}>
          <p className={styles.closingText}>
            {t('footer.readyPrefix', { defaultValue: 'Ready to try it? ' })}
            <a href="#upload">
              {t('footer.dropLink', {
                defaultValue: 'Drop a file at the top of this page.',
              })}
            </a>
          </p>
          {copy.relatedLinks != null && copy.relatedLinks.length > 0 && (
            <nav
              className={styles.related}
              aria-label={t('sections.related', { defaultValue: 'Related' })}
            >
              <h2 className={styles.relatedHeading}>
                {t('sections.related', { defaultValue: 'Related' })}
              </h2>
              <ul className={styles.relatedList}>
                {copy.relatedLinks.map((link, idx) => {
                  const linkKey = `${pageKeyPrefix}.relatedLinks.${idx}`;
                  return (
                    <li key={link.href} lang={languageOfKey(linkKey)}>
                      <a href={link.href}>{pageText(linkKey, link.label)}</a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          )}
        </div>
      </section>
    </div>
  );
}

export default LandingPage;
