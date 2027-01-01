import { useTranslation } from 'react-i18next';

import ExternalLinkIcon from '../../../components/icons/ExternalLinkIcon';
import type { NoteTypeStarter } from '../../../lib/backend/templates';
import styles from '../TemplatesPage.module.css';

// A saved copy can contain arbitrary data. Only link to published template
// sources pinned to a revision of the public 2anki repository.
const templateSource =
  /^https:\/\/github\.com\/2anki\/2anki\.net\/tree\/[0-9a-f]{40}\/src\/templates\/[a-z0-9-]+$/;

export function TemplateSourceLink({
  source,
  compact = false,
}: Pick<NoteTypeStarter, 'source'> & { compact?: boolean }) {
  const { t } = useTranslation('tools');
  if (
    !source ||
    typeof source.url !== 'string' ||
    !templateSource.test(source.url) ||
    (source.license !== 'AGPLv3' && source.license !== 'MIT')
  ) {
    return null;
  }

  const label = t('templates.sourceAndLicense', { license: source.license });
  return (
    <a
      href={source.url}
      className={compact ? styles.sourceIcon : styles.sourceLink}
      aria-label={label}
      title={compact ? label : undefined}
      target="_blank"
      rel="noopener noreferrer"
    >
      {compact ? <ExternalLinkIcon width={15} height={15} /> : label}
    </a>
  );
}
