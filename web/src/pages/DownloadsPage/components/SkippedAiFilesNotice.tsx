import { useTranslation } from 'react-i18next';
import type { SkippedAiFile } from '../../../lib/interfaces/UserUpload';
import styles from '../DownloadsPage.module.css';

// A Map so a reason off the wire can never reach an Object.prototype key.
const WHY_KEYS = new Map<string, string>([
  ['declined', 'skippedAiFiles.why.declined'],
  ['too_large', 'skippedAiFiles.why.too_large'],
  ['no_text', 'skippedAiFiles.why.no_text'],
  ['unreadable', 'skippedAiFiles.why.unreadable'],
  ['provider_unavailable', 'skippedAiFiles.why.provider_unavailable'],
]);

const LISTED_FILES = 5;

function PartialFilesLine({
  lead,
  files,
}: Readonly<{ lead: string; files: SkippedAiFile[] }>) {
  if (files.length === 0) return null;
  return (
    <p className={styles.emptyToggleText}>
      {lead}{' '}
      {files.slice(0, LISTED_FILES).map((file, index) => (
        <span key={`${index}-${file.name}`}>
          {index > 0 && ', '}
          <span data-hj-suppress style={{ fontWeight: 500 }}>
            {file.name}
          </span>
        </span>
      ))}
    </p>
  );
}

interface SkippedAiFilesNoticeProps {
  files: SkippedAiFile[];
}

export function SkippedAiFilesNotice({
  files,
}: Readonly<SkippedAiFilesNoticeProps>) {
  const { t } = useTranslation('downloadsx');
  const named = files.flatMap((file) => {
    const whyKey = WHY_KEYS.get(file.reason);
    return whyKey == null ? [] : [{ name: file.name, why: t(whyKey) }];
  });
  // Credits with no plan paid for part of these files: they made cards, just
  // not all of them, so they get their own line instead of "no cards came
  // from", worded by why the rest was left.
  const partial = files.filter((file) => file.reason === 'credits_ran_out');
  const slow = files.filter((file) => file.reason === 'took_too_long');
  const stopped = files.filter((file) => file.reason === 'stopped_early');
  if (
    named.length === 0 &&
    partial.length === 0 &&
    slow.length === 0 &&
    stopped.length === 0
  ) {
    return null;
  }
  const unlisted = named.length - LISTED_FILES;

  return (
    <div
      className={styles.emptyToggleNotice}
      style={{ overflowWrap: 'anywhere' }}
    >
      <PartialFilesLine lead={t('skippedAiFiles.partial')} files={partial} />
      <PartialFilesLine lead={t('skippedAiFiles.partialSlow')} files={slow} />
      <PartialFilesLine
        lead={t('skippedAiFiles.partialStopped')}
        files={stopped}
      />
      {named.length > 0 && (
        <>
          <p className={styles.emptyToggleText}>
            {t('skippedAiFiles.lead', { count: named.length })}
          </p>
          <ul>
            {named.slice(0, LISTED_FILES).map(({ name, why }, index) => (
              <li key={`${index}-${name}`}>
                <span data-hj-suppress style={{ fontWeight: 500 }}>
                  {name}
                </span>
                : {why}
              </li>
            ))}
          </ul>
          {unlisted > 0 && (
            <p className={styles.emptyToggleText}>
              {t('skippedAiFiles.more', { count: unlisted })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
