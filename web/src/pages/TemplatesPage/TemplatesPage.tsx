import { useCallback, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import ChevronRightIcon from '../../components/icons/ChevronRightIcon';
import { track } from '../../lib/analytics/track';
import {
  type NoteTypeStarter,
  deleteUserTemplate,
  getDefaultNoteTypes,
  getOfficialNoteTypes,
  getUserTemplates,
} from '../../lib/backend/templates';
import { isCommunityTemplate } from '../../lib/isCommunityTemplate';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import sharedStyles from '../../styles/shared.module.css';
import styles from './TemplatesPage.module.css';
import { TemplateCard } from './components/TemplateCard';

const categories = ['all', 'basic', 'cloze', 'language', 'medical'] as const;
const moreCategories = [
  'code',
  'math',
  'notion',
  'type-the-answer',
  'image-occlusion',
] as const;
type Category = (typeof categories)[number] | (typeof moreCategories)[number];

function inCategory(starter: NoteTypeStarter, category: Category) {
  if (category === 'all') return true;
  if (category === 'basic' || category === 'cloze') {
    return starter.baseType === category;
  }
  return Array.isArray(starter.tags) && starter.tags.includes(category);
}

function matchesSearch(
  starter: NoteTypeStarter,
  words: string[],
  labels: { key: Category; label: string }[]
) {
  if (!words.length) return true;
  const text = [
    starter.name,
    starter.description,
    starter.baseType,
    ...(Array.isArray(starter.tags) ? starter.tags : []),
    ...labels
      .filter(({ key }) => inCategory(starter, key))
      .map(({ label }) => label),
    ...starter.noteType.flds.map((field) => field.name),
  ]
    .join(' ')
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

async function loadCollections() {
  const [defaults, conversions, user] = await Promise.all([
    getDefaultNoteTypes(),
    getOfficialNoteTypes().catch(() => []),
    getUserTemplates().catch(() => ({ templates: [], hiddenIds: [] })),
  ]);
  const seen = new Set<string>();
  function unique(items: NoteTypeStarter[]) {
    return items.filter((item) => {
      if (!item?.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }
  const saved = unique(user.templates);
  for (const id of user.hiddenIds) seen.add(id);
  const published = unique(conversions);
  const editor = unique(defaults);
  return {
    saved,
    community: [...editor, ...published].filter(isCommunityTemplate),
    starters: editor.filter((item) => !isCommunityTemplate(item)),
    official: published.filter((item) => !isCommunityTemplate(item)),
  };
}

type Collections = Awaited<ReturnType<typeof loadCollections>>;

export function TemplatesPage() {
  useCanonicalLink(canonicalUrl('/templates'));
  const { t } = useTranslation('tools');
  const [collections, setCollections] = useState<Collections | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');

  useEffect(() => {
    let cancelled = false;
    loadCollections()
      .then((library) => {
        if (!cancelled) setCollections(library);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDelete = useCallback(async (starter: NoteTypeStarter) => {
    await deleteUserTemplate(starter.id);
    setCollections(
      (current) =>
        current && {
          ...current,
          saved: current.saved.filter((item) => item.id !== starter.id),
        }
    );
  }, []);

  function chooseCategory(next: Category) {
    setCategory(next);
    track('note_type_gallery_used', { action: 'filter', category: next });
  }

  const sections = [
    {
      key: 'community',
      id: 'community-note-types-heading',
      title: t('templates.communityTemplates'),
      detail: t('templates.communityDetail'),
    },
    {
      key: 'saved',
      id: 'your-note-types-heading',
      title: t('templates.yourNoteTypes'),
    },
    {
      key: 'starters',
      id: 'starter-note-types-heading',
      title: t('templates.starterNoteTypes'),
      detail: t('templates.starterDetail'),
    },
    {
      key: 'official',
      id: 'official-note-types-heading',
      title: t('templates.officialTemplates'),
      detail: t('templates.officialDetail'),
    },
  ] as const;
  const search = query.trim().toLowerCase();
  const words = search ? search.split(/\s+/) : [];
  const labels = [...categories, ...moreCategories]
    .filter((key) => key !== 'all')
    .map((key) => ({ key, label: t(`templates.category.${key}`) }));
  const library = sections.map((section) => {
    const items = collections?.[section.key] ?? [];
    const matches = items.filter((item) => matchesSearch(item, words, labels));
    return {
      ...section,
      total: items.length,
      matches: matches.length,
      items: matches.filter((item) => inCategory(item, category)),
    };
  });
  const hasTemplates = library.some((section) => section.total > 0);
  const allCount = library.reduce(
    (count, section) => count + section.matches,
    0
  );
  const resultCount = library.reduce(
    (count, section) => count + section.items.length,
    0
  );
  const selectedMore = moreCategories.find((option) => option === category);

  return (
    <div className={`${sharedStyles.page} ${styles.gallery}`}>
      <Helmet>
        <title>{t('templates.pageTitle')} | 2anki</title>
      </Helmet>
      <header className={styles.pageHeaderRow}>
        <div>
          <h1 className={sharedStyles.title}>{t('templates.heading')}</h1>
          <p className={sharedStyles.subtitle}>{t('templates.subtitle')}</p>
        </div>
        <Link
          to="/templates/new"
          className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
        >
          <svg
            aria-hidden="true"
            width="17"
            height="17"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M10 3v14M3 10h14" />
          </svg>
          {t('templates.newNoteType')}
        </Link>
      </header>

      {loadError && (
        <div className={styles.error} role="alert">
          {t('templates.loadErrorPrefix')} {t('templates.couldNotLoad')}
        </div>
      )}

      {collections && !hasTemplates && (
        <div className={styles.emptyCard}>
          <h2>{t('templates.emptyTitle')}</h2>
          <p>{t('templates.emptyBody')}</p>
        </div>
      )}

      {hasTemplates && (
        <div className={styles.toolbar}>
          <label className={styles.search}>
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              strokeWidth="1.8"
              stroke="currentColor"
              fill="none"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="10.5" cy="10.5" r="7.25" />
              <path d="M16 16l5 5" />
            </svg>
            <input
              data-hj-suppress=""
              type="search"
              aria-label={t('templates.search')}
              placeholder={t('templates.search')}
              value={query}
              onChange={(event) => {
                const next = event.target.value;
                if (!search && next.trim()) {
                  track('note_type_gallery_used', { action: 'search' });
                }
                setQuery(next);
              }}
            />
          </label>
          <div
            role="group"
            aria-label={t('templates.categories')}
            className={styles.filters}
          >
            {categories.map((option) => (
              <button
                type="button"
                key={option}
                aria-pressed={option === category}
                onClick={() => chooseCategory(option)}
              >
                {t(`templates.category.${option}`)}
                {option === 'all' && (
                  <span className={styles.count}>{allCount}</span>
                )}
              </button>
            ))}
            <span className={styles.moreFilter}>
              <select
                aria-label={t('templates.moreCategories')}
                className={selectedMore ? styles.active : undefined}
                value={selectedMore ?? ''}
                onChange={(event) => {
                  const next = moreCategories.find(
                    (option) => option === event.target.value
                  );
                  if (next) chooseCategory(next);
                }}
              >
                <option value="" disabled>
                  {t('templates.more')}
                </option>
                {moreCategories.map((option) => (
                  <option key={option} value={option}>
                    {t(`templates.category.${option}`)}
                  </option>
                ))}
              </select>
              <ChevronRightIcon width={16} height={16} />
            </span>
          </div>
          <span className={sharedStyles.srOnly} role="status">
            {t('templates.results')} {resultCount}
          </span>
        </div>
      )}

      {hasTemplates && resultCount === 0 && (
        <div className={styles.emptyCard}>
          <h2>{t('templates.noMatches')}</h2>
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={() => {
              setQuery('');
              setCategory('all');
            }}
          >
            {t('templates.clearFilters')}
          </button>
        </div>
      )}

      {library.map(
        (section) =>
          section.items.length > 0 && (
            <section
              key={section.key}
              className={styles.section}
              aria-labelledby={section.id}
            >
              <h2 id={section.id} className={styles.sectionHeading}>
                {section.title}
              </h2>
              {'detail' in section && (
                <p className={styles.sectionDetail}>{section.detail}</p>
              )}
              <ul className={styles.list}>
                {section.items.map((starter) => (
                  <TemplateCard
                    key={starter.id}
                    starter={starter}
                    onDelete={
                      section.key === 'saved' ? handleDelete : undefined
                    }
                  />
                ))}
              </ul>
            </section>
          )
      )}
    </div>
  );
}

export default TemplatesPage;
