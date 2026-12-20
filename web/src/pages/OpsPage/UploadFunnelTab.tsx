import sharedStyles from '../../styles/shared.module.css';
import styles from './OpsPage.module.css';
import { buildClaudePrompt } from './buildClaudePrompt';
import CopyForClaudeButton from './CopyForClaudeButton';
import { useOpsWindow } from './opsWindow';
import { useUploadFunnel } from './useUploadFunnel';
import {
  UploadFunnelOriginBreakdown,
  UploadFunnelReach,
  UploadFunnelStages,
} from './uploadFunnelTypes';

const THIN_SPACE = '\u2009';

const DIRECT_ORIGIN_LABEL = 'Direct / unknown';

const UNRELIABLE_VALUE = '\u2014';

const SIGNUP_UNRELIABLE_NOTICE =
  'Signup tracking under-fired before 2026-09-09, so the signup count and the download-to-signup rate undercount for any window reaching back before then. Read the 7-day window for a reliable signup number.';

const SIGNUP_UNRELIABLE_FOOTNOTE =
  'Signup tracking reliable from 2026-09-09; earlier windows undercount';

function originLabel(origin: string | null): string {
  return origin == null || origin.trim() === '' ? DIRECT_ORIGIN_LABEL : origin;
}

function renderOriginRows(
  byOrigin: UploadFunnelOriginBreakdown[],
  signupReliable: boolean
) {
  if (byOrigin.length === 0) {
    return (
      <p className={styles.emptyHint}>
        No origin-attributed events in this window yet.
      </p>
    );
  }
  return (
    <div className={styles.tableScroll}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Origin</th>
            <th>Uploaded</th>
            <th>Downloaded</th>
            <th>Signed up</th>
            <th>Purchased</th>
            <th>Upload → download</th>
            <th>Download → paid</th>
          </tr>
        </thead>
        <tbody>
          {byOrigin.map((row) => (
            <tr key={row.origin ?? DIRECT_ORIGIN_LABEL}>
              <td>{originLabel(row.origin)}</td>
              <td className={styles.numeric}>
                {formatCount(row.stages.upload_started)}
              </td>
              <td className={styles.numeric}>
                {formatCount(row.stages.deck_downloaded)}
              </td>
              <td className={styles.numeric}>
                {signupReliable
                  ? formatCount(row.stages.signup)
                  : UNRELIABLE_VALUE}
              </td>
              <td className={styles.numeric}>{formatCount(row.stages.paid)}</td>
              <td className={styles.numeric}>
                {formatRate(row.upload_to_download_rate_pct)}
              </td>
              <td className={styles.numeric}>
                {formatRate(row.download_to_paid_rate_pct)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function formatCount(n: number): string {
  if (n < 10000) {
    return String(n);
  }
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, THIN_SPACE);
}

export function formatRate(n: number): string {
  return `${n.toFixed(1)}%`;
}

interface CountTile {
  key: keyof UploadFunnelStages;
  label: string;
  muted: boolean;
}

const COUNT_TILES: CountTile[] = [
  { key: 'upload_started', label: 'Upload started', muted: false },
  { key: 'conversion_succeeded', label: 'Conversion succeeded', muted: false },
  { key: 'deck_downloaded', label: 'Deck downloaded', muted: false },
  { key: 'paywall_shown', label: 'Paywall shown', muted: false },
  { key: 'signup', label: 'Signup', muted: false },
  { key: 'paid', label: 'Paid', muted: false },
  { key: 'conversion_failed', label: 'Conversion failed', muted: true },
];

interface RateHero {
  label: string;
  rate: number;
  step: keyof UploadFunnelReach;
  unreliable: boolean;
  fromNoun: string;
  reachedVerb: string;
  emptyFootnote: string;
}

const EMPTY_STEP_REACH = { from: 0, reached: 0 };

function renderRateFootnote(
  hero: RateHero,
  reach: UploadFunnelReach | undefined,
  window: string
): string {
  if (hero.unreliable) {
    return SIGNUP_UNRELIABLE_FOOTNOTE;
  }
  const step = reach?.[hero.step] ?? EMPTY_STEP_REACH;
  if (step.from > 0) {
    return `${formatCount(step.reached)} of ${formatCount(step.from)} ${hero.fromNoun} also ${hero.reachedVerb} · ${window}`;
  }
  return hero.emptyFootnote;
}

export default function UploadFunnelTab() {
  const window = useOpsWindow();
  const { data, error, isLoading } = useUploadFunnel(window);

  const stages = data?.stages ?? null;
  const signupReliable = data?.signup_reliable ?? true;

  const rateHeroes: RateHero[] = [
    {
      label: 'Upload to download',
      rate: data?.upload_to_download_rate_pct ?? 0,
      step: 'upload_to_download',
      unreliable: false,
      fromNoun: 'uploaders',
      reachedVerb: 'downloaded',
      emptyFootnote: 'No uploads in this window',
    },
    {
      label: 'Download to signup',
      rate: data?.download_to_signup_rate_pct ?? 0,
      step: 'download_to_signup',
      unreliable: !signupReliable,
      fromNoun: 'downloaders',
      reachedVerb: 'signed up',
      emptyFootnote: 'No downloads in this window',
    },
    {
      label: 'Download to paid',
      rate: data?.download_to_paid_rate_pct ?? 0,
      step: 'download_to_paid',
      unreliable: false,
      fromNoun: 'downloaders',
      reachedVerb: 'paid',
      emptyFootnote: 'No downloads in this window',
    },
  ];

  return (
    <>
      <p className={styles.panelSubtitle}>
        Distinct-identity counts per stage, from upload through signup to paid.
        Each rate counts only identities from the earlier stage that also
        reached the next one in the same window.
      </p>

      <div className={styles.tabHeader}>
        <div className={styles.controls}>
          <CopyForClaudeButton
            getText={() =>
              data == null ? '' : buildClaudePrompt('upload-funnel', data)
            }
            disabled={data == null}
          />
        </div>
      </div>

      {error != null && (
        <div className={`${sharedStyles.alertDanger} ${styles.banner}`}>
          {error.message}
        </div>
      )}

      {data?.error != null && (
        <div className={`${sharedStyles.alertDanger} ${styles.banner}`}>
          {data.error}
        </div>
      )}

      {stages != null && !signupReliable && (
        <div className={`${styles.noticeBanner} ${styles.banner}`}>
          {SIGNUP_UNRELIABLE_NOTICE}
        </div>
      )}

      {stages != null && (
        <>
          {rateHeroes.map((hero) => (
            <div
              key={hero.label}
              className={`${sharedStyles.surface} ${styles.rateHero}`}
            >
              <p className={styles.rateHeroLabel}>{hero.label}</p>
              <p className={styles.rateHeroValue}>
                {hero.unreliable ? UNRELIABLE_VALUE : formatRate(hero.rate)}
              </p>
              <p className={styles.rateHeroFootnote}>
                {renderRateFootnote(hero, data?.reach, window)}
              </p>
            </div>
          ))}

          <div className={styles.cardGrid}>
            {COUNT_TILES.map((tile) => {
              const unreliable = tile.key === 'signup' && !signupReliable;
              return (
                <div
                  key={tile.key}
                  className={
                    tile.muted
                      ? `${sharedStyles.surface} ${styles.card} ${styles.cardMuted}`
                      : `${sharedStyles.surface} ${styles.card}`
                  }
                >
                  <p className={styles.cardTitle}>{tile.label}</p>
                  <p className={styles.cardValue}>
                    {unreliable
                      ? UNRELIABLE_VALUE
                      : formatCount(stages[tile.key])}
                  </p>
                </div>
              );
            })}
          </div>

          <p className={styles.panelSubtitle}>
            By origin — where each identity first arrived (attributed from the
            first-touch cookie), ordered by upload volume.
          </p>
          {renderOriginRows(data?.by_origin ?? [], signupReliable)}
        </>
      )}

      {isLoading && data == null && (
        <p className={styles.emptyHint}>Reading the funnel</p>
      )}
    </>
  );
}
