import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ChevronRightIcon from '../../components/icons/ChevronRightIcon';
import { track } from '../../lib/analytics/track';
import {
  type NoteTypeStarter,
  deleteUserTemplate,
  getDefaultNoteTypes,
  getOfficialNoteTypes,
  getUserTemplates,
} from '../../lib/backend/templates';
import { featuredNoteTypeRank } from '../../lib/featuredNoteTypeIds';
import sharedStyles from '../../styles/shared.module.css';
import styles from './TemplatesPage.module.css';
import { TemplateCard, TemplatePreset } from './components/TemplateCard';
import { groupGalleryNoteTypes } from './galleryCollections';
import galleryNoteTypes from './galleryNoteTypes.json';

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
  if (!Array.isArray(starter.tags)) return false;
  return (
    starter.tags.includes(category) ||
    (category === 'math' && starter.tags.includes('science'))
  );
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
  return groupGalleryNoteTypes(defaults, conversions, user);
}

type Collections = Awaited<ReturnType<typeof loadCollections>>;

const seededCollections = groupGalleryNoteTypes(
  galleryNoteTypes.defaults,
  galleryNoteTypes.official
);
seededCollections.community.sort(
  (left, right) =>
    featuredNoteTypeRank(left.id) - featuredNoteTypeRank(right.id)
);
seededCollections.official.sort(
  (left, right) =>
    featuredNoteTypeRank(left.id) - featuredNoteTypeRank(right.id)
);

export function TemplateLibrary({
  onPick,
}: Readonly<{ onPick?: (starter: NoteTypeStarter) => void }>) {
  const { t } = useTranslation('tools');
  const [collections, setCollections] = useState<Collections | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [expanded, setExpanded] = useState<
    Partial<Record<keyof Collections, boolean>>
  >({});
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<Category>('all');

  useEffect(() => {
    let cancelled = false;
    loadCollections()
      .then((library) => {
        if (!cancelled) {
          setCollections(library);
          track('note_type_gallery_used', {
            action: 'view',
            surface: onPick ? 'picker' : 'gallery',
          });
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [onPick]);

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
      key: 'official',
      id: 'official-note-types-heading',
      title: t('templates.officialTemplates'),
      detail: t('templates.officialDetail'),
    },
    {
      key: 'starters',
      id: 'starter-note-types-heading',
      title: t('templates.starterNoteTypes'),
      detail: t('templates.starterDetail'),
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

  const filtered = search.length > 0 || category !== 'all';
  const saved = library.find((section) => section.key === 'saved');
  return (
    <>
      {!collections && !loadError && (
        <>
          {(
            [
              ['community', t('templates.communityTemplates')],
              ['official', t('templates.officialTemplates')],
              ['starters', t('templates.starterNoteTypes')],
            ] as const
          ).map(([key, title]) => {
            const items = seededCollections[key];
            if (!items.length) return null;
            return (
              <section key={key} className={styles.section}>
                <h2 className={styles.sectionHeading}>{title}</h2>
                <ul className={styles.list}>
                  {items.map((starter) => (
                    <li key={starter.id}>
                      <p>{starter.name}</p>
                      <p>{starter.description}</p>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}

      {loadError && (
        <div className={styles.error} role="alert">
          {t('templates.couldNotLoad')}
        </div>
      )}

      {collections && !hasTemplates && (
        <div className={styles.emptyCard}>
          {onPick ? (
            <p>{t('templates.noStarters')}</p>
          ) : (
            <>
              <h2>{t('templates.emptyTitle')}</h2>
              <p>{t('templates.emptyBody')}</p>
            </>
          )}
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
              ref={searchInput}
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
          {saved && saved.items.length > 0 && (
            <a
              className={styles.savedJump}
              aria-label={saved.title}
              title={saved.title}
              href={'#' + saved.id}
              onClick={() =>
                track('note_type_gallery_used', { action: 'saved_collection' })
              }
            >
              <svg
                aria-hidden="true"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              >
                <path d="M6 4a1 1 0 011-1h10a1 1 0 011 1v17l-6-4-6 4z" />
              </svg>
              <span>{saved.title}</span>
            </a>
          )}
        </div>
      )}

      {hasTemplates && (
        <div className={filtered ? styles.results : sharedStyles.srOnly}>
          <span role="status">
            {resultCount === 0 ? (
              t('templates.noMatches')
            ) : (
              <>
                {t('templates.results')}{' '}
                <span className={styles.count}>{resultCount}</span>
              </>
            )}
          </span>
          {filtered && (
            <button
              type="button"
              className={styles.viewAll}
              onClick={() => {
                setQuery('');
                setCategory('all');
                searchInput.current?.focus();
              }}
            >
              {t('templates.clearFilters')}
            </button>
          )}
        </div>
      )}

      {library.map(({ key, id, title, items, ...section }) => {
        if (!items.length) return null;
        const limited = !filtered && items.length > 3;
        const open = expanded[key] ?? false;
        const visible = limited && !open ? items.slice(0, 3) : items;
        return (
          <section key={key} className={styles.section} aria-labelledby={id}>
            <div className={styles.sectionHeader}>
              <h2 id={id} tabIndex={-1} className={styles.sectionHeading}>
                {title}
              </h2>
              {'detail' in section && (
                <span className={sharedStyles.srOnly}>{section.detail}</span>
              )}
              {limited ? (
                <button
                  type="button"
                  className={styles.viewAll}
                  aria-expanded={open}
                  aria-controls={id + '-list'}
                  aria-describedby={id}
                  onClick={() => {
                    setExpanded((current) => ({ ...current, [key]: !open }));
                    if (!open)
                      track('note_type_gallery_used', {
                        action: 'expand',
                        collection: key,
                      });
                  }}
                >
                  {open
                    ? t('templates.showLess')
                    : t('templates.viewAll', { total: items.length })}
                  <ChevronRightIcon width={16} height={16} />
                </button>
              ) : (
                <span className={styles.sectionCount}>{items.length}</span>
              )}
            </div>
            <ul
              id={id + '-list'}
              className={styles.list}
              data-collapsed={limited && !open}
            >
              {visible.map((starter) =>
                onPick ? (
                  <TemplatePreset
                    key={starter.id}
                    starter={starter}
                    owned={key === 'saved'}
                    onPick={onPick}
                  />
                ) : (
                  <TemplateCard
                    key={starter.id}
                    starter={starter}
                    onDelete={key === 'saved' ? handleDelete : undefined}
                  />
                )
              )}
            </ul>
          </section>
        );
      })}
    </>
  );
}
