import type {
  HeardAboutCount,
  HeardAboutNote,
} from '@server/types/ops/HeardAbout';

import sharedStyles from '../../styles/shared.module.css';
import styles from './OpsPage.module.css';
import { formatCount } from './opsHelpers';
import { useHeardAboutAnswers } from './useHeardAboutAnswers';

const COLUMNS: { source: string | null; label: string }[] = [
  { source: 'friend_or_classmate', label: 'Friend' },
  { source: 'teacher_or_course', label: 'Teacher or course' },
  { source: 'youtube_or_tiktok', label: 'YouTube or TikTok' },
  { source: 'search', label: 'Search' },
  { source: 'ai_assistant', label: 'AI assistant' },
  { source: 'other', label: 'Somewhere else' },
  { source: null, label: 'Closed' },
];

const sourceLabel = (source: string | null): string =>
  COLUMNS.find((column) => column.source === source)?.label ?? String(source);

const countryLabel = (country: string | null): string => country ?? 'Unknown';

function groupByMonthAndCountry(counts: HeardAboutCount[]) {
  const groups = new Map<
    string,
    { month: string; country: string; bySource: Map<string | null, number> }
  >();
  for (const { month, country, source, count } of counts) {
    const key = `${month} ${countryLabel(country)}`;
    const group = groups.get(key) ?? {
      month,
      country: countryLabel(country),
      bySource: new Map<string | null, number>(),
    };
    group.bySource.set(source, count);
    groups.set(key, group);
  }
  return Array.from(groups.entries());
}

function CountsTable({ counts }: Readonly<{ counts: HeardAboutCount[] }>) {
  if (counts.length === 0) {
    return <p className={styles.emptyHint}>No answers yet.</p>;
  }
  return (
    <div className={styles.tableScroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Month</th>
            <th>Country</th>
            {COLUMNS.map((column) => (
              <th key={column.label}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groupByMonthAndCountry(counts).map(([key, group]) => (
            <tr key={key}>
              <td>{group.month}</td>
              <td>{group.country}</td>
              {COLUMNS.map((column) => (
                <td key={column.label} className={styles.numeric}>
                  {formatCount(group.bySource.get(column.source) ?? 0)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NotesTable({ notes }: Readonly<{ notes: HeardAboutNote[] }>) {
  if (notes.length === 0) {
    return null;
  }
  return (
    <>
      <p className={styles.panelSubtitle}>Newest 200 written notes.</p>
      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Month</th>
              <th>Country</th>
              <th>Answer</th>
              <th>In their words</th>
            </tr>
          </thead>
          <tbody>
            {notes.map((note, index) => (
              <tr key={`${note.month}-${index}`}>
                <td>{note.month}</td>
                <td>{countryLabel(note.country)}</td>
                <td>{sourceLabel(note.source)}</td>
                <td data-hj-suppress>{note.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function HeardAboutTab() {
  const { data, error, isLoading } = useHeardAboutAnswers();

  return (
    <>
      <p className={styles.panelSubtitle}>
        Answers by month (UTC) and signup country. Closed means the question was
        dismissed. Unknown means no signup country was recorded.
      </p>

      {error != null && (
        <div className={`${sharedStyles.alertDanger} ${styles.banner}`}>
          {error.message}
        </div>
      )}

      {data != null && (
        <>
          <CountsTable counts={data.counts} />
          <NotesTable notes={data.notes} />
        </>
      )}

      {isLoading && <p className={styles.emptyHint}>Reading answers</p>}
    </>
  );
}
