import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { DocsSidebar } from './DocsSidebar';
import { DocContent } from './DocContent';
import { DocsHome } from './DocsHome';
import { DocsSearchTrigger } from './DocsSearchTrigger';
import { DocsSearch } from './DocsSearch';
import { loadDoc, resolveSlug } from './loader';
import { buildDocDescription, buildDocTitle } from './docMeta';
import type { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import { useCanonicalLink } from '../../lib/seo/useCanonicalLink';
import { pinDocumentLanguage } from '../../lib/i18n/documentLanguage';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import styles from './DocsPage.module.css';

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.codePointAt(end - 1) === 47) end--;
  return end === value.length ? value : value.slice(0, end);
}

function docCanonical(slug: string, found: boolean): string | undefined {
  if (slug === '') return canonicalUrl('/documentation');
  if (found) return canonicalUrl(`/documentation/${resolveSlug(slug)}`);
  return undefined;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
}

interface DocsPageProps {
  setErrorMessage: ErrorHandlerType;
}

export default function DocsPage({ setErrorMessage }: Readonly<DocsPageProps>) {
  const params = useParams();
  const { i18n } = useTranslation();
  const appLanguage = useAppLanguage();
  const slug = stripTrailingSlashes(params['*'] ?? '');
  const [searchOpen, setSearchOpen] = useState(false);

  const doc = slug ? loadDoc(slug, i18n.resolvedLanguage) : null;
  const metaTitle = buildDocTitle(doc?.frontmatter.title);
  const metaDescription =
    doc != null ? buildDocDescription(doc.frontmatter, doc.body) : undefined;
  useCanonicalLink(docCanonical(slug, doc != null));
  const contentLanguage = doc?.language ?? appLanguage;

  useLayoutEffect(() => {
    if (!slug) return;
    return pinDocumentLanguage(contentLanguage);
  }, [slug, contentLanguage]);

  const openSearch = useCallback(() => setSearchOpen(true), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (event.key === '/' && !searchOpen && !isTypingTarget(event.target)) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  return (
    <div className={styles.layout}>
      <Helmet>
        <title>{metaTitle}</title>
        {metaDescription != null && (
          <meta name="description" content={metaDescription} />
        )}
      </Helmet>

      <div className={styles.mobileSearch}>
        <DocsSearchTrigger onOpen={openSearch} />
      </div>

      <aside id="docs-sidebar" className={styles.sidebarWrapper}>
        <DocsSidebar onSearch={openSearch} activeSlug={slug} />
      </aside>

      <DocsSearch isOpen={searchOpen} onClose={closeSearch} />

      <main className={styles.main}>
        {slug ? (
          <DocContent slug={slug} setErrorMessage={setErrorMessage} />
        ) : (
          <DocsHome />
        )}
      </main>
    </div>
  );
}
