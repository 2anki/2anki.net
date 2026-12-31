import { useEffect } from 'react';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import NotFoundPage from '../NotFoundPage';
import { PhotoToDeckStart } from '../../components/PhotoToDeckStart/PhotoToDeckStart';
import UploadForm from '../UploadPage/components/UploadForm/UploadForm';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { track } from '../../lib/analytics/track';
import { landingViewProps } from '../../lib/adClick';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { useOgUrlMeta } from '../../lib/seo/useOgUrlMeta';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { AnswerConnectorLinks } from './AnswerConnectorLinks';
import { AnswerFigure } from './AnswerFigures';
import { ANSWERS_PAGES } from './answersConfig';
import styles from './AnswersPage.module.css';
import { buildArticleJsonLd, buildFaqJsonLd } from './answersJsonLd';

export { buildArticleJsonLd, buildFaqJsonLd };

interface Props {
  setErrorMessage: ErrorHandlerType;
}

function AnswersPage({ setErrorMessage }: Readonly<Props>) {
  const { t, i18n } = useTranslation('landing');
  const appLanguage = useAppLanguage();
  const languageOfKey = (key: string) =>
    i18n.getResource(appLanguage, 'landing', key) == null ? 'en' : appLanguage;
  const { slug } = useParams<{ slug: string }>();
  const config = slug == null ? undefined : ANSWERS_PAGES.get(slug);

  useEffect(() => {
    if (config == null) return;
    track('landing_page_viewed', landingViewProps(`/answers/${config.slug}`));
  }, [config]);

  const pageUrl =
    config == null ? undefined : canonicalUrl(`/answers/${config.slug}`);
  const canonical =
    config?.canonicalPathname == null
      ? pageUrl
      : canonicalUrl(config.canonicalPathname);
  useCanonicalLink(canonical);
  useOgUrlMeta(pageUrl);

  if (config == null) {
    return <NotFoundPage />;
  }

  const articleJsonLd = buildArticleJsonLd(config);
  const faqJsonLd = buildFaqJsonLd(config);

  return (
    <div className={styles.page}>
      <Helmet>
        <title>{config.title}</title>
        <meta name="description" content={config.description} />
        <meta property="og:title" content={config.title} />
        <meta property="og:description" content={config.description} />
        <meta property="og:type" content="article" />
        <script type="application/ld+json">{articleJsonLd}</script>
        {faqJsonLd && <script type="application/ld+json">{faqJsonLd}</script>}
      </Helmet>

      <h1
        className={styles.h1}
        lang={languageOfKey(`answers.${config.slug}.h1`)}
      >
        {t(`answers.${config.slug}.h1`, { defaultValue: config.h1 })}
      </h1>
      <p
        className={styles.intro}
        lang={languageOfKey(`answers.${config.slug}.intro`)}
      >
        {t(`answers.${config.slug}.intro`, { defaultValue: config.intro })}
      </p>

      {config.connectors != null && (
        <AnswerConnectorLinks
          path={`/answers/${config.slug}`}
          connectors={config.connectors}
        />
      )}

      {config.startsInPhotoToDeck === true && (
        <PhotoToDeckStart source={`/answers/${config.slug}`} />
      )}

      {config.uploadPrompt != null && (
        <section className={styles.upload}>
          <h2
            className={styles.sectionHeading}
            lang={languageOfKey(`answers.${config.slug}.uploadPrompt`)}
          >
            {t(`answers.${config.slug}.uploadPrompt`, {
              defaultValue: config.uploadPrompt,
            })}
          </h2>
          <UploadForm setErrorMessage={setErrorMessage} deckHeadingLevel={3} />
        </section>
      )}

      {config.sections.map((section) => (
        <div key={section.heading} className={styles.section} lang="en">
          <h2 className={styles.sectionHeading}>{section.heading}</h2>
          <p className={styles.sectionBody}>{section.body}</p>
          {section.figure && (
            <AnswerFigure
              kind={section.figure.kind}
              caption={section.figure.caption}
            />
          )}
        </div>
      ))}

      {config.faqs && config.faqs.length > 0 && (
        <div className={styles.section}>
          <h2 className={styles.sectionHeading}>
            {t('answers.faqHeading', {
              defaultValue: 'Frequently asked questions',
            })}
          </h2>
          {config.faqs.map((faq) => (
            <div key={faq.q} lang="en">
              <h3 className={styles.sectionHeading}>{faq.q}</h3>
              <p className={styles.sectionBody}>{faq.a}</p>
            </div>
          ))}
        </div>
      )}

      <nav
        className={styles.related}
        aria-label={t('sections.related', { defaultValue: 'Related' })}
      >
        <p className={styles.relatedHeading}>
          {t('sections.related', { defaultValue: 'Related' })}
        </p>
        <ul className={styles.relatedList} lang="en">
          {config.relatedLinks.map((link) => (
            <li key={link.href}>
              <a href={link.href} className={styles.relatedLink}>
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

export default AnswersPage;
