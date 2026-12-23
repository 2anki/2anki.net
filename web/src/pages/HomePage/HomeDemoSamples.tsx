import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { HumerusDiagram } from './HomeDemoDiagram';
import styles from './HomeDemo.module.css';

export const NOTE_TYPES = [
  'basic',
  'reversed',
  'cloze',
  'overlappingCloze',
  'input',
  'mcq',
  'occlusion',
] as const;

export type NoteType = (typeof NOTE_TYPES)[number];

export const NOTE_TYPE_EVENT_NAMES: Readonly<Record<NoteType, string>> = {
  basic: 'basic',
  reversed: 'reversed',
  cloze: 'cloze',
  overlappingCloze: 'overlapping_cloze',
  input: 'input',
  mcq: 'mcq',
  occlusion: 'occlusion',
};

export type FrontLayout = 'text' | 'list' | 'figure';

export interface BasicCard {
  front: string;
  back: string;
  detail?: string;
}

export interface SampleCard {
  front: ReactNode;
  back: ReactNode;
  field?: string;
}

export interface NoteSample {
  sourceTitle: string;
  sourceCount: string;
  hint: string;
  note: ReactNode;
  cards: readonly SampleCard[];
  layout: FrontLayout;
  replacesFront: boolean;
}

function Blank() {
  return <span className={styles.blank}>[...]</span>;
}

function Revealed({ children }: Readonly<{ children?: ReactNode }>) {
  return <span className={styles.revealed}>{children}</span>;
}

function Plain({ children }: Readonly<{ children?: ReactNode }>) {
  return <span>{children}</span>;
}

function ClozeSentence({
  asked,
  back,
}: Readonly<{ asked: number; back: boolean }>) {
  const hidden = back ? <Revealed /> : <Blank />;

  return (
    <Trans
      ns="homepage"
      i18nKey="example.samples.clozeSentence"
      components={{
        first: asked === 0 ? hidden : <Plain />,
        second: asked === 1 ? hidden : <Plain />,
      }}
    />
  );
}

function OpenToggle({
  head,
  children,
}: Readonly<{ head: ReactNode; children: ReactNode }>) {
  return (
    <div className={styles.toggles}>
      <div className={`${styles.note} ${styles.active}`}>
        <div className={styles.noteHead}>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M4 2.5 11 7l-7 4.5Z" fill="currentColor" />
          </svg>
          <span>{head}</span>
        </div>
        <div className={styles.noteBody}>{children}</div>
      </div>
    </div>
  );
}

function CheckIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="m2.5 6.2 2.3 2.3 4.7-5" />
    </svg>
  );
}

const MCQ_LETTERS = ['A', 'B', 'C', 'D'] as const;
const MCQ_CORRECT = 1;

function McqOptions({
  options,
  back,
  correctLabel,
}: Readonly<{
  options: readonly string[];
  back: boolean;
  correctLabel: string;
}>) {
  return (
    <ol className={styles.options}>
      {options.map((option, index) => {
        const correct = back && index === MCQ_CORRECT;

        return (
          <li
            key={option}
            className={
              correct ? `${styles.option} ${styles.correct}` : styles.option
            }
          >
            <span className={styles.letter}>{MCQ_LETTERS[index]}</span>
            <span>{option}</span>
            {correct && (
              <>
                <CheckIcon />
                <span className={styles.srOnly}>{correctLabel}</span>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function PlexusLines({
  items,
  asked,
  back,
}: Readonly<{ items: readonly string[]; asked: number; back: boolean }>) {
  return (
    <ol className={styles.lines}>
      {items.map((item, index) => {
        if (index !== asked) return <li key={item}>{item}</li>;
        return (
          <li key={item}>{back ? <Revealed>{item}</Revealed> : <Blank />}</li>
        );
      })}
    </ol>
  );
}

export function useNoteSample(
  type: NoteType,
  basicCards: readonly BasicCard[]
): NoteSample {
  const { t } = useTranslation('homepage');
  const notionPage = t('example.notionPage');
  const oneToggle = t('example.toggleCount', { count: 1 });
  const answer = t('example.answer');
  const roots = t('example.samples.rootsDetail');

  switch (type) {
    case 'basic':
      return {
        sourceTitle: notionPage,
        sourceCount: t('example.toggleCount', { count: basicCards.length }),
        hint: t('example.notionHint'),
        note: null,
        layout: 'text',
        replacesFront: false,
        cards: basicCards.map((card) => ({
          front: <p>{card.front}</p>,
          back: (
            <>
              <strong>{card.back}</strong>
              {card.detail && <p>{card.detail}</p>}
            </>
          ),
        })),
      };
    case 'reversed': {
      const supplies = t('example.samples.reversedBack');
      return {
        sourceTitle: notionPage,
        sourceCount: oneToggle,
        hint: t('example.hints.reversed'),
        note: (
          <OpenToggle head={answer}>
            <p>{supplies}</p>
          </OpenToggle>
        ),
        layout: 'text',
        replacesFront: false,
        cards: [
          { front: <p>{answer}</p>, back: <strong>{supplies}</strong> },
          { front: <p>{supplies}</p>, back: <strong>{answer}</strong> },
        ],
      };
    }
    case 'cloze':
      return {
        sourceTitle: notionPage,
        sourceCount: oneToggle,
        hint: t('example.hints.cloze'),
        note: (
          <OpenToggle
            head={
              <Trans
                ns="homepage"
                i18nKey="example.samples.clozeSentence"
                components={{ first: <code />, second: <code /> }}
              />
            }
          >
            <p>{roots}</p>
          </OpenToggle>
        ),
        layout: 'text',
        replacesFront: true,
        cards: [0, 1].map((asked) => ({
          front: (
            <p>
              <ClozeSentence asked={asked} back={false} />
            </p>
          ),
          back: (
            <>
              <p className={styles.inPlace}>
                <ClozeSentence asked={asked} back />
              </p>
              <p>{roots}</p>
            </>
          ),
        })),
      };
    case 'overlappingCloze': {
      const items = [
        t('example.samples.plexusRoots'),
        t('example.samples.plexusTrunks'),
        t('example.samples.plexusDivisions'),
        t('example.samples.plexusCords'),
        t('example.samples.plexusBranches'),
      ];
      return {
        sourceTitle: notionPage,
        sourceCount: oneToggle,
        hint: t('example.hints.overlappingCloze'),
        note: (
          <OpenToggle head={t('example.samples.plexusTitle')}>
            <ol className={styles.noteList}>
              {items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ol>
          </OpenToggle>
        ),
        layout: 'list',
        replacesFront: true,
        cards: items.map((_, asked) => ({
          front: <PlexusLines items={items} asked={asked} back={false} />,
          back: <PlexusLines items={items} asked={asked} back />,
        })),
      };
    }
    case 'input': {
      const prompt = t('example.samples.inputPrompt');
      const typed = t('example.samples.inputAnswer');
      return {
        sourceTitle: notionPage,
        sourceCount: oneToggle,
        hint: t('example.hints.input'),
        note: (
          <OpenToggle
            head={
              <>
                {prompt} <strong>{typed}</strong>
              </>
            }
          >
            <p>{roots}</p>
          </OpenToggle>
        ),
        layout: 'text',
        replacesFront: false,
        cards: [
          {
            front: <p>{prompt}</p>,
            field: t('example.samples.inputField'),
            back: (
              <>
                <strong>{typed}</strong>
                <p>{roots}</p>
              </>
            ),
          },
        ],
      };
    }
    case 'mcq': {
      const question = t('example.firstQuestion');
      const options = [
        t('example.secondAnswer'),
        answer,
        t('example.samples.medianNerve'),
        t('example.samples.ulnarNerve'),
      ];
      const correctLabel = t('example.samples.correct');
      return {
        sourceTitle: notionPage,
        sourceCount: oneToggle,
        hint: t('example.hints.mcq'),
        note: (
          <OpenToggle head={question}>
            <ul className={styles.todos}>
              {options.map((option, index) => (
                <li key={option}>
                  <span className={styles.checkbox}>
                    {index === MCQ_CORRECT && (
                      <span
                        role="img"
                        aria-label={t('example.samples.checked')}
                      >
                        <CheckIcon />
                      </span>
                    )}
                  </span>
                  {option}
                </li>
              ))}
            </ul>
          </OpenToggle>
        ),
        layout: 'list',
        replacesFront: true,
        cards: [
          {
            front: (
              <>
                <p className={styles.question}>{question}</p>
                <McqOptions
                  options={options}
                  back={false}
                  correctLabel={correctLabel}
                />
              </>
            ),
            back: (
              <>
                <p className={styles.question}>{question}</p>
                <McqOptions
                  options={options}
                  back
                  correctLabel={correctLabel}
                />
              </>
            ),
          },
        ],
      };
    }
    case 'occlusion': {
      const labels = [
        t('example.samples.humerusHead'),
        t('example.samples.humerusNeck'),
        t('example.samples.humerusShaft'),
      ];
      return {
        sourceTitle: t('example.imageSource'),
        sourceCount: t('example.boxCount', { count: labels.length }),
        hint: t('example.hints.occlusion'),
        note: <HumerusDiagram mode="editor" />,
        layout: 'figure',
        replacesFront: true,
        cards: labels.map((label, asked) => ({
          front: (
            <>
              <span className={styles.srOnly}>
                {t('example.samples.occlusionPrompt', { number: asked + 1 })}
              </span>
              <HumerusDiagram mode="front" asked={asked} />
            </>
          ),
          back: (
            <>
              <HumerusDiagram mode="back" asked={asked} />
              <span className={styles.srOnly}>{label}</span>
            </>
          ),
        })),
      };
    }
  }
}
