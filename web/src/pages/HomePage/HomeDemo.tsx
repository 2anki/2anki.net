import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { IosAppLink } from '../../components/IosAppLink/IosAppLink';
import { isIosDevice } from '../../lib/device/isIosDevice';
import styles from './HomeDemo.module.css';

const FORMATS = ['Notion', 'PDF', 'Markdown'] as const;

type Format = (typeof FORMATS)[number];

interface DemoCard {
  front: string;
  back: string;
  detail?: string;
}

interface DemoExample {
  title: string;
  deck: string;
  file?: string;
  hint: string;
  cards: readonly DemoCard[];
}

function useExamples(): Record<Format, DemoExample> {
  const { t } = useTranslation('homepage');
  const notion = t('example.deckName');
  const pdf = t('example.pdf.name');
  const markdown = t('example.markdown.name');

  return {
    Notion: {
      title: notion,
      deck: notion,
      hint: t('example.notionHint'),
      cards: [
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
      ],
    },
    PDF: {
      title: t('example.pdf.title'),
      deck: pdf,
      file: `${pdf}.pdf`,
      hint: t('example.pdf.hint'),
      cards: [
        {
          front: t('example.pdf.diastole'),
          back: t('example.pdf.diastoleText'),
        },
        {
          front: t('example.pdf.systole'),
          back: t('example.pdf.systoleText'),
        },
        {
          front: t('example.pdf.sounds'),
          back: t('example.pdf.soundsText'),
        },
      ],
    },
    Markdown: {
      title: markdown,
      deck: markdown,
      file: `${markdown}.md`,
      hint: t('example.markdown.hint'),
      cards: [
        {
          front: t('example.markdown.rate'),
          back: t('example.markdown.rateAnswer'),
        },
        {
          front: t('example.markdown.delay'),
          back: t('example.markdown.delayAnswer'),
        },
        {
          front: t('example.markdown.spread'),
          back: t('example.markdown.spreadAnswer'),
        },
      ],
    },
  };
}

const SOURCE_CLASS: Record<Format, string | undefined> = {
  Notion: styles.notion,
  PDF: styles.pdf,
  Markdown: styles.markdown,
};

function FormatIcon({ format }: Readonly<{ format: Format }>) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      width="18"
      height="18"
    >
      {format === 'Notion' && (
        <>
          <rect x="3" y="2" width="14" height="16" rx="1.5" />
          <path d="M6 6h8M6 10l2 2 2-2M12 11h2M8 15h6" />
        </>
      )}
      {format === 'PDF' && <path d="M4 2h8l4 4v12H4zM12 2v5h4M7 10h6M7 13h6" />}
      {format === 'Markdown' && (
        <path d="M7 3 4 17M15 3l-3 14M2 7h16M1 13h16" />
      )}
    </svg>
  );
}

function DirectionIcon({ previous }: Readonly<{ previous: boolean }>) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={previous ? 'M21 12H3m7-7-7 7 7 7' : 'M3 12h18m-7-7 7 7-7 7'} />
    </svg>
  );
}

interface SourceProps {
  format: Format;
  example: DemoExample;
  current: number;
  onSelect: (index: number) => void;
}

function Source({ format, example, current, onSelect }: Readonly<SourceProps>) {
  const notion = format === 'Notion';
  const markdown = format === 'Markdown';
  const sourceClass = SOURCE_CLASS[format];

  return (
    <div className={styles.source}>
      {example.file && <p className={styles.file}>{example.file}</p>}
      <div className={sourceClass}>
        <h3 className={styles.sourceTitle}>
          {markdown && '# '}
          {example.title}
        </h3>
        {example.cards.map((card, index) => {
          const selected = current === index;

          return (
            <button
              key={card.front}
              type="button"
              className={styles.item}
              aria-expanded={notion ? selected : undefined}
              aria-current={!notion && selected ? 'true' : undefined}
              onClick={() => onSelect(index)}
            >
              {notion && (
                <span className={styles.triangle} aria-hidden="true" />
              )}
              <span className={styles.question}>
                {markdown && '## '}
                {card.front}
              </span>
              {(!notion || selected) && (
                <span className={styles.inside}>
                  <span className={styles.answer}>{card.back}</span>
                  {card.detail && (
                    <span className={styles.detail}>{card.detail}</span>
                  )}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <p className={styles.hint}>{example.hint}</p>
    </div>
  );
}

interface PreviewProps {
  example: DemoExample;
  current: number;
  onSelect: (index: number) => void;
}

function Preview({ example, current, onSelect }: Readonly<PreviewProps>) {
  const { t } = useTranslation('homepage');
  const count = example.cards.length;
  const card = example.cards[current];

  return (
    <div className={styles.stage}>
      <div className={styles.deckLine}>
        <span>{example.deck}</span>
        <span>Basic</span>
      </div>
      <div className={styles.stack}>
        <figure className={styles.card} aria-label={t('example.cardStep')}>
          <div className={styles.front}>
            <span className={styles.srOnly}>{t('example.front')}</span>
            <p>{card.front}</p>
          </div>
          <div className={styles.back}>
            <span className={styles.srOnly}>{t('example.back')}</span>
            <p>{card.back}</p>
            {card.detail && <p className={styles.detail}>{card.detail}</p>}
          </div>
        </figure>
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
  );
}

export function HomeDemo() {
  const { t } = useTranslation('homepage');
  const examples = useExamples();
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [active, setActive] = useState<Format>('Notion');
  const [current, setCurrent] = useState(0);
  const example = examples[active];

  const selectFormat = (format: Format) => {
    if (format === active) return;
    setActive(format);
    setCurrent(0);
  };

  const handleKey = (
    event: KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    let next: number;

    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % FORMATS.length;
        break;
      case 'ArrowLeft':
        next = (index + FORMATS.length - 1) % FORMATS.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = FORMATS.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    selectFormat(FORMATS[next]);
    tabs.current[next]?.focus();
  };

  return (
    <section className={styles.demo} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className={styles.srOnly}>
        {t('example.heading')}
      </h2>
      <div className={styles.frame}>
        <div className={styles.toolbar}>
          <div
            role="tablist"
            aria-label={t('example.tabs')}
            className={styles.tabs}
          >
            {FORMATS.map((format, index) => (
              <button
                key={format}
                ref={(element) => {
                  tabs.current[index] = element;
                }}
                id={`${id}-tab-${format}`}
                type="button"
                role="tab"
                aria-selected={active === format}
                aria-controls={`${id}-panel-${format}`}
                tabIndex={active === format ? 0 : -1}
                onFocus={() => selectFormat(format)}
                onClick={() => selectFormat(format)}
                onKeyDown={(event) => handleKey(event, index)}
              >
                <FormatIcon format={format} />
                {format}
              </button>
            ))}
          </div>
          <span className={styles.output}>
            {t('example.fileLine', {
              name: example.deck,
              count: example.cards.length,
            })}
          </span>
        </div>
        {FORMATS.map((format) => (
          <div
            key={format}
            id={`${id}-panel-${format}`}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${format}`}
            hidden={active !== format}
            className={styles.panel}
          >
            {active === format && (
              <>
                <Source
                  format={format}
                  example={example}
                  current={current}
                  onSelect={setCurrent}
                />
                <Preview
                  example={example}
                  current={current}
                  onSelect={setCurrent}
                />
              </>
            )}
          </div>
        ))}
      </div>
      {isIosDevice() && (
        <div className={styles.study}>
          <IosAppLink placement="home_study_step" copy="study" />
        </div>
      )}
    </section>
  );
}
