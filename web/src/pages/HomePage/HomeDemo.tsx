import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IosAppLink } from '../../components/IosAppLink/IosAppLink';
import { isIosDevice } from '../../lib/device/isIosDevice';
import styles from './HomeDemo.module.css';

interface DemoCard {
  front: string;
  back: string;
  detail?: string;
}

function useCards(): readonly DemoCard[] {
  const { t } = useTranslation('homepage');

  return [
    {
      front: t('example.firstQuestion'),
      back: t('example.answer'),
      detail: t('example.answerDetail'),
    },
    {
      front: t('example.secondQuestion'),
      back: t('example.secondAnswer'),
    },
    {
      front: t('example.thirdQuestion'),
      back: t('example.thirdAnswer'),
    },
  ];
}

function FileIcon() {
  return (
    <svg
      width="16"
      height="18"
      viewBox="0 0 16 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 1h6l5 5v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1Z" />
      <path d="M9 1v5h5M5 10h6M5 13h4" />
    </svg>
  );
}

function ScreenIcon() {
  return (
    <svg
      width="19"
      height="18"
      viewBox="0 0 19 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1.5" y="1.5" width="16" height="11" rx="1.5" />
      <path d="M4 15h11M6 17h7" />
    </svg>
  );
}

function DirectionIcon({ previous }: Readonly<{ previous: boolean }>) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={previous ? 'm10 3-5 5 5 5' : 'm6 3 5 5-5 5'} />
    </svg>
  );
}

function Connector() {
  return (
    <div className={styles.bridge} aria-hidden="true">
      <svg
        className={styles.horizontal}
        data-testid="home-connector-horizontal"
        viewBox="0 0 144 144"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M0 32h25c21 0 17 40 42 40" opacity=".4" />
          <path d="M0 112h25c21 0 17-40 42-40" opacity=".4" />
          <path d="M0 72h135" strokeWidth="2.5" />
          <path
            d="m124 61 11 11-11 11"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </g>
        <circle cx="1" cy="32" r="3" fill="currentColor" opacity=".4" />
        <circle cx="1" cy="112" r="3" fill="currentColor" opacity=".4" />
        <circle cx="1" cy="72" r="5" fill="currentColor" />
        <circle
          cx="72"
          cy="72"
          r="14"
          fill="var(--color-primary-light)"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <path
          d="M67 68h10M67 72h10M67 76h6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <svg
        className={styles.vertical}
        data-testid="home-connector-vertical"
        viewBox="0 0 64 64"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M12 4v6c0 12 20 9 20 22M52 4v6c0 12-20 9-20 22"
          strokeWidth="1.5"
          opacity=".4"
        />
        <path
          d="M32 4v51m-7-7 7 7 7-7"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          cx="32"
          cy="30"
          r="5"
          fill="var(--color-primary-light)"
          strokeWidth="2"
        />
      </svg>
    </div>
  );
}

interface PanelProps {
  id: string;
  deck: string;
  cards: readonly DemoCard[];
  current: number;
  onSelect: (index: number) => void;
}

function Source({ id, deck, cards, current, onSelect }: Readonly<PanelProps>) {
  const { t } = useTranslation('homepage');

  return (
    <div className={styles.panel} role="group" aria-labelledby={`${id}-source`}>
      <div className={styles.panelHeading}>
        <p id={`${id}-source`} className={styles.panelTitle}>
          <span className={styles.step} aria-hidden="true">
            01
          </span>
          {t('example.notionPage')}
        </p>
        <span className={styles.count}>
          {t('example.toggleCount', { count: cards.length })}
        </span>
      </div>
      <div className={styles.paper}>
        <div className={styles.documentIcon}>
          <FileIcon />
        </div>
        <h3 className={styles.sourceTitle}>{deck}</h3>
        <div className={styles.toggles}>
          {cards.map((card, index) => {
            const selected = current === index;
            const bodyId = `${id}-note-${index}`;

            return (
              <div
                key={bodyId}
                className={`${styles.note} ${selected ? styles.active : ''}`}
              >
                <button
                  type="button"
                  aria-current={selected ? 'true' : undefined}
                  aria-controls={bodyId}
                  onClick={() => onSelect(index)}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <path d="M4 2.5 11 7l-7 4.5Z" fill="currentColor" />
                  </svg>
                  <span>{card.front}</span>
                </button>
                <div id={bodyId} className={styles.noteBody} hidden={!selected}>
                  <strong>{card.back}</strong>
                  {card.detail && <p>{card.detail}</p>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className={styles.caption}>
        <svg
          width="18"
          height="18"
          viewBox="0 0 18 18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M5 2v10a2 2 0 0 0 2 2h7m-3-3 3 3-3 3" />
        </svg>
        <span>{t('example.notionHint')}</span>
      </div>
    </div>
  );
}

interface PreviewProps extends PanelProps {
  revealed: boolean;
  onReveal: () => void;
}

function Preview({
  id,
  deck,
  cards,
  current,
  onSelect,
  revealed,
  onReveal,
}: Readonly<PreviewProps>) {
  const { t } = useTranslation('homepage');
  const count = cards.length;
  const card = cards[current];
  const answerId = `${id}-answer`;

  return (
    <div className={styles.panel} role="group" aria-labelledby={`${id}-result`}>
      <div className={styles.panelHeading}>
        <p id={`${id}-result`} className={styles.panelTitle}>
          <span className={styles.step} aria-hidden="true">
            02
          </span>
          {t('example.ankiDeck')}
        </p>
        <span className={styles.count}>
          {t('example.cardCount', { count })}
        </span>
      </div>
      <div className={styles.stack}>
        <figure className={styles.deck} aria-label={t('example.cardStep')}>
          <div className={styles.toolbar}>
            <div className={styles.deckName}>
              <ScreenIcon />
              <span>{deck}</span>
            </div>
            <span className={styles.noteType}>Basic</span>
          </div>
          <div className={styles.face}>
            <div className={styles.front}>
              <span className={styles.srOnly}>{t('example.front')}</span>
              <p>{card.front}</p>
            </div>
            <div id={answerId} className={styles.answer} hidden={!revealed}>
              <span className={styles.srOnly}>{t('example.back')}</span>
              <strong>{card.back}</strong>
              {card.detail && <p>{card.detail}</p>}
            </div>
          </div>
          <div className={styles.review}>
            <button type="button" aria-controls={answerId} onClick={onReveal}>
              {revealed ? t('example.hideAnswer') : t('example.showAnswer')}
            </button>
          </div>
        </figure>
      </div>
      <div className={`${styles.caption} ${styles.deckCaption}`}>
        <div className={styles.file}>
          <FileIcon />
          <span>{`${deck}.apkg`}</span>
        </div>
        <div className={styles.pager}>
          <button
            type="button"
            aria-label={t('example.previous')}
            onClick={() => onSelect((current + count - 1) % count)}
          >
            <DirectionIcon previous />
          </button>
          <span role="status">
            <span className={styles.srOnly}>
              {t('example.position', { current: current + 1, count })}
            </span>
            <span aria-hidden="true">
              {current + 1} / {count}
            </span>
          </span>
          <button
            type="button"
            aria-label={t('example.next')}
            onClick={() => onSelect((current + 1) % count)}
          >
            <DirectionIcon previous={false} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function HomeDemo() {
  const { t } = useTranslation('homepage');
  const id = useId();
  const cards = useCards();
  const deck = t('example.deckName');
  const [current, setCurrent] = useState(0);
  const [revealed, setRevealed] = useState(false);

  const selectCard = (index: number) => {
    if (index === current) return;
    setCurrent(index);
    setRevealed(false);
  };

  const panelProps = {
    id,
    deck,
    cards,
    current,
    onSelect: selectCard,
  };

  return (
    <section className={styles.demo} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className={styles.srOnly}>
        {t('example.heading')}
      </h2>
      <div className={styles.panels}>
        <Source {...panelProps} />
        <Connector />
        <Preview
          {...panelProps}
          revealed={revealed}
          onReveal={() => setRevealed((value) => !value)}
        />
      </div>
      {isIosDevice() && (
        <div className={styles.study}>
          <IosAppLink placement="home_study_step" copy="study" />
        </div>
      )}
    </section>
  );
}
