import { useTranslation } from 'react-i18next';

import type { NoteTypeStarter } from '../../../lib/backend/templates';
import styles from '../TemplatesPage.module.css';

// A saved copy can contain arbitrary data. Only link to published template
// sources pinned to a revision of the public 2anki repository.
const templateSource =
  /^https:\/\/github\.com\/2anki\/2anki\.net\/tree\/[0-9a-f]{40}\/src\/templates\/[a-z0-9-]+$/;

export function TemplateSourceLink({
  source,
}: Pick<NoteTypeStarter, 'source'>) {
  const { t } = useTranslation('tools');
  if (
    !source ||
    typeof source.url !== 'string' ||
    !templateSource.test(source.url) ||
    typeof source.license !== 'string'
  ) {
    return null;
  }

  return (
    <a
      href={source.url}
      className={styles.sourceLink}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t('templates.sourceAndLicense', { license: source.license })}
    </a>
  );
}
