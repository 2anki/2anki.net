import { useTranslation } from 'react-i18next';
import styles from './HomeDemo.module.css';

export type DiagramMode = 'editor' | 'front' | 'back';

interface DiagramProps {
  mode: DiagramMode;
  asked?: number;
}

const BOXES = [
  { key: 'humerusHead', left: '14%', top: '13%' },
  { key: 'humerusNeck', left: '36%', top: '86%' },
  { key: 'humerusShaft', left: '68%', top: '15%' },
] as const;

function labelShown(
  mode: DiagramMode,
  index: number,
  asked: number | undefined
) {
  if (mode === 'editor') return true;
  return mode === 'back' && index === asked;
}

function maskClass(
  mode: DiagramMode,
  index: number,
  asked: number | undefined
) {
  if (mode === 'editor') return `${styles.mask} ${styles.maskDraft}`;
  if (index !== asked) return styles.mask;
  if (mode === 'front') return `${styles.mask} ${styles.maskAsked}`;
  return `${styles.mask} ${styles.maskRevealed}`;
}

function Humerus() {
  return (
    <svg
      className={styles.humerus}
      viewBox="0 0 320 200"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g className={styles.leaders} strokeWidth="1.25" strokeLinecap="round">
        <path d="M46 68V40" />
        <path d="M104 106l10 52" />
        <path d="M200 89l14-50" />
      </g>
      <g className={styles.bone} strokeWidth="1.5" strokeLinejoin="round">
        <path d="M62 72c18 3 30 14 48 16h152c16 0 24-12 36-10 12 2 14 16 8 24 6 8 2 20-10 20-12-2-18-14-34-16H110c-18 2-30 13-48 16Z" />
        <circle cx="46" cy="96" r="30" />
      </g>
    </svg>
  );
}

export function HumerusDiagram({ mode, asked }: Readonly<DiagramProps>) {
  const { t } = useTranslation('homepage');

  return (
    <div
      className={styles.diagram}
      role="img"
      aria-label={t('example.samples.diagram')}
    >
      <Humerus />
      {BOXES.map((box, index) => {
        const shown = labelShown(mode, index, asked);

        return (
          <span
            key={box.key}
            className={maskClass(mode, index, asked)}
            style={{ left: box.left, top: box.top }}
          >
            <span
              className={styles.maskLabel}
              style={shown ? undefined : { visibility: 'hidden' }}
            >
              {t(`example.samples.${box.key}`)}
            </span>
            {mode !== 'editor' && !shown && (
              <span className={styles.maskNumber}>{index + 1}</span>
            )}
            {mode === 'editor' && (
              <span className={styles.draftNumber}>{index + 1}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
