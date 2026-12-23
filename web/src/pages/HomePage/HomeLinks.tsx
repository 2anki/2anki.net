import { useTranslation } from 'react-i18next';
import { TrustNote } from '../../components/TrustNote/TrustNote';
import styles from './HomePage.module.css';

const POPULAR_CONVERSIONS = [
  { href: '/notion-to-anki/', labelKey: 'home.popularConversions.notion' },
  { href: '/pdf-to-anki/', labelKey: 'home.popularConversions.pdf' },
  {
    href: '/ai-flashcard-generator/',
    labelKey: 'home.popularConversions.ai',
  },
  { href: '/convert/', labelKey: 'home.popularConversions.browseAll' },
] as const;

const STUDY_LINKS = [
  { href: '/usmle-anki/', label: 'USMLE' },
  { href: '/step1-anki/', label: 'Step 1' },
  { href: '/nclex-anki/', label: 'NCLEX' },
  { href: '/mcat-anki/', label: 'MCAT' },
  { href: '/nursing-flashcards/', labelKey: 'home.studyLinks.nursingSchool' },
  { href: '/anki-for-japanese/', labelKey: 'home.studyLinks.japanese' },
] as const;

export function HomeLinks() {
  const { t } = useTranslation();
  const { t: tHome } = useTranslation('homepage');
  const popularHeading = t('home.popularConversions.heading');
  const studyHeading = t('home.studyLinks.heading');

  return (
    <div className={styles.linksArea}>
      <div className={`${styles.container} ${styles.links}`}>
        <div className={styles.linksTrust}>
          <TrustNote />
          <a href="#home-drop" className={styles.textLink}>
            {tHome('links.convert')}
          </a>
        </div>
        <nav className={styles.linkGroup} aria-labelledby="home-popular-title">
          <h2 id="home-popular-title" className={styles.linkGroupTitle}>
            {popularHeading}
          </h2>
          <ul className={styles.linkList}>
            {POPULAR_CONVERSIONS.map((link) => (
              <li key={link.href}>
                <a href={link.href}>{t(link.labelKey)}</a>
              </li>
            ))}
          </ul>
        </nav>
        <nav className={styles.linkGroup} aria-labelledby="home-study-title">
          <h2 id="home-study-title" className={styles.linkGroupTitle}>
            {studyHeading}
          </h2>
          <ul className={styles.linkList}>
            {STUDY_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href}>
                  {'labelKey' in link ? t(link.labelKey) : link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
