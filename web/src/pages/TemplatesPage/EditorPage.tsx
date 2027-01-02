import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { AiProviderRefusal } from '../../components/AiProviderRefusal/AiProviderRefusal';
import ConsentModal from '../../components/ConsentModal/ConsentModal';
import { parseAiProviderId } from '../../lib/aiProvider/aiProviders';
import {
  AIChatMessage,
  AnkiNoteType,
  NoteTypeStarter,
  aiGenerateNoteType,
  aiModifyNoteType,
  getDefaultNoteTypes,
  getOfficialNoteTypes,
  getUserTemplates,
  isAiProviderConsentRequired,
  isAiProviderUnavailable,
  saveUserTemplate,
} from '../../lib/backend/templates';
import { track } from '../../lib/analytics/track';
import { supportsCardOptions } from '../../lib/isCommunityTemplate';
import { useUserLocals } from '../../lib/hooks/useUserLocals';
import ArrowLeftIcon from '../../components/icons/ArrowLeftIcon';
import { SessionCta } from '../../components/SessionCta/SessionCta';
import { isPayingUser } from '../../components/NavigationBar/helpers/getPlanLabel';
import sharedStyles from '../../styles/shared.module.css';
import editorStyles from './EditorPage.module.css';
import galleryStyles from './TemplatesPage.module.css';
import { TemplateLibrary } from './TemplateLibrary';
import { downloadTemplate } from './components/TemplateCard';
import DownloadIcon from '../../components/icons/DownloadIcon';
import CloseIcon from '../../components/icons/CloseIcon';
import { CodeEditor } from './components/CodeEditor/CodeEditor';
import { PreviewFrame } from './components/PreviewFrame';
import { TemplateSourceLink } from './components/TemplateSourceLink';
import {
  BaseType,
  buildEmptyNoteType,
  duplicateStarter,
} from './lib/buildNoteType';
import {
  addField as addFieldOp,
  removeField as removeFieldOp,
  renameField as renameFieldOp,
  setPreviewValue as setPreviewValueOp,
} from './lib/editFields';
import { buildPreviewDocument } from './renderNoteTypePreview';
import { isImeComposing } from '../../lib/keyboard/isImeComposing';

type Pane = 'front' | 'back' | 'css';

function fingerprintStarter(s: NoteTypeStarter): string {
  const nt = s.noteType;
  return JSON.stringify({
    name: s.name,
    description: s.description,
    baseType: s.baseType,
    css: nt.css,
    type: nt.type,
    flds: nt.flds.map((f) => ({ name: f.name, ord: f.ord })),
    tmpls: nt.tmpls.map((t) => ({
      name: t.name,
      ord: t.ord,
      qfmt: t.qfmt,
      afmt: t.afmt,
    })),
  });
}

function getSaveLabel(
  saving: boolean,
  shouldFork: boolean,
  t: TFunction<'tools'>
): string {
  if (saving) return t('templates.saving');
  return shouldFork ? t('templates.saveAsCopy') : t('templates.save');
}

function StartIllustration({ type }: Readonly<{ type: BaseType | 'ai' }>) {
  return (
    <svg
      aria-hidden="true"
      className={editorStyles[type]}
      width="66"
      height="56"
      viewBox="0 0 72 58"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g transform="rotate(-11 33 28)">
        <rect
          x="6"
          y="8"
          width="49"
          height="34"
          rx="6"
          fill="currentColor"
          fillOpacity=".18"
        />
      </g>
      <g transform="rotate(6 41 32)">
        <rect
          x="16"
          y="14"
          width="49"
          height="34"
          rx="6"
          fill="var(--color-bg-primary)"
        />
        {type === 'basic' && (
          <>
            <path d="M26 25h17M26 36h28" />
            <path d="M26 30.5h26" opacity=".38" />
          </>
        )}
        {type === 'cloze' && (
          <>
            <path d="M24 27h7m20 0h6M24 37h24" />
            <rect
              x="35"
              y="23"
              width="12"
              height="8"
              rx="2"
              fill="currentColor"
              fillOpacity=".25"
              strokeDasharray="2 3"
            />
          </>
        )}
        {type === 'ai' && (
          <path
            d="M38 20c1 7 3 10 10 11-7 1-9 4-10 11-1-7-3-10-10-11 7-1 9-4 10-11ZM53 20v7m-3.5-3.5h7"
            fill="currentColor"
            fillOpacity=".18"
          />
        )}
      </g>
    </svg>
  );
}

interface PresetPickerProps {
  onPick: (pick: NoteTypeStarter | BaseType) => void;
}

function PresetPicker({ onPick }: Readonly<PresetPickerProps>) {
  const { t } = useTranslation('tools');
  const [showAI, setShowAI] = useState(false);
  return (
    <div className={`${sharedStyles.page} ${galleryStyles.gallery}`}>
      <Helmet>
        <title>{t('templates.newPageTitle')} | 2anki</title>
      </Helmet>
      <Link to="/templates/" className={editorStyles.backLink}>
        <ArrowLeftIcon width={15} height={15} />
        {t('templates.noteTypesBack')}
      </Link>
      <header className={editorStyles.pickerHeader}>
        <h1 className={sharedStyles.title}>{t('templates.newPageTitle')}</h1>
        <p className={sharedStyles.subtitle}>
          {t('templates.startNewSubtitle')}
        </p>
      </header>
      <div
        className={editorStyles.starts}
        role="group"
        aria-label={t('templates.fromScratch')}
      >
        {(['basic', 'cloze'] as const).map((type) => (
          <button
            type="button"
            key={type}
            onClick={() => {
              track('note_type_gallery_used', {
                action: 'blank',
                category: type,
              });
              onPick(type);
            }}
          >
            <StartIllustration type={type} />
            <span>
              <strong>
                {type === 'basic'
                  ? t('templates.blankBasic')
                  : t('templates.blankCloze')}
              </strong>
              <span>
                {type === 'basic'
                  ? t('templates.blankBasicDesc')
                  : t('templates.blankClozeDesc')}
              </span>
            </span>
          </button>
        ))}
        <button
          type="button"
          aria-expanded={showAI}
          aria-controls="draft-with-claude"
          onClick={() => {
            if (!showAI) track('note_type_gallery_used', { action: 'open_ai' });
            setShowAI(!showAI);
          }}
        >
          <StartIllustration type="ai" />
          <span>
            <strong>{t('templates.askClaude')}</strong>
            <span>{t('templates.describeNoteType')}</span>
          </span>
        </button>
      </div>
      <div id="draft-with-claude">
        {showAI && <AIGenerateSection onGenerated={onPick} />}
      </div>
      <TemplateLibrary onPick={onPick} />
    </div>
  );
}

function AiUpgradePanel() {
  const { t } = useTranslation('tools');

  useEffect(() => {
    track('paywall_shown', { surface: 'note_type_ai' });
  }, []);

  return (
    <div
      className={editorStyles.aiUpgradePanel}
      data-testid="note-type-ai-upgrade-panel"
    >
      <p className={editorStyles.aiUpgradeBody}>
        {t('templates.aiPaywallBody')}
      </p>
      <Link
        to="/pricing/?source=note-type-ai-paywall"
        className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
        onClick={() =>
          track('paywall_upgrade_clicked', { surface: 'note_type_ai' })
        }
      >
        {t('templates.aiPaywallSeePlans')}
      </Link>
    </div>
  );
}

interface AIGenerateSectionProps {
  onGenerated: (pick: NoteTypeStarter) => void;
}

function AIGenerateSection({ onGenerated }: Readonly<AIGenerateSectionProps>) {
  const { t } = useTranslation('tools');
  const { data: userLocals, refetch: refetchUserLocals } = useUserLocals();
  const paying = isPayingUser(userLocals?.locals);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const [askingConsent, setAskingConsent] = useState(false);

  const onSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await aiGenerateNoteType(prompt);
      onGenerated(result.starter);
    } catch (error) {
      if (isAiProviderConsentRequired(error)) {
        void refetchUserLocals();
        setAskingConsent(true);
        return;
      }
      setError(
        isAiProviderUnavailable(error) ? (
          <AiProviderRefusal />
        ) : (
          t('templates.couldNotGenerateShort')
        )
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={editorStyles.presetSection}
      aria-labelledby="preset-ai-heading"
    >
      <h2 id="preset-ai-heading" className={sharedStyles.srOnly}>
        {t('templates.describeNoteType')}
      </h2>
      {askingConsent && (
        <ConsentModal
          purpose="noteType"
          providerId={
            parseAiProviderId(userLocals?.aiProviders?.chosen) ?? 'anthropic'
          }
          onAccept={() => {
            setAskingConsent(false);
            void onSubmit();
          }}
          onDismiss={() => setAskingConsent(false)}
        />
      )}
      {userLocals &&
        (paying ? (
          <>
            <p className={editorStyles.presetSubtitle}>
              {t('templates.describeSubtitle')}
            </p>
            <div className={editorStyles.aiPromptRow}>
              <input
                className={editorStyles.aiPromptInput}
                data-hj-suppress
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder={t('templates.aiPromptPlaceholder')}
                aria-label={t('templates.aiPromptAria')}
                disabled={busy}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !isImeComposing(event) &&
                    !busy &&
                    prompt.trim().length > 0
                  ) {
                    onSubmit();
                  }
                }}
              />
              <button
                type="button"
                className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                onClick={onSubmit}
                disabled={busy || prompt.trim().length === 0}
              >
                {busy ? t('templates.drafting') : t('templates.draftIt')}
              </button>
            </div>
            {error && (
              <p className={editorStyles.aiError} role="alert">
                {error}
              </p>
            )}
          </>
        ) : (
          <AiUpgradePanel />
        ))}
    </section>
  );
}

async function findStarter(id: string) {
  const [defaults, official, user] = await Promise.all([
    getDefaultNoteTypes().catch(() => []),
    getOfficialNoteTypes().catch(() => []),
    getUserTemplates().catch(() => ({ templates: [], hiddenIds: [] })),
  ]);
  const owned = user.templates.find((s) => s.id === id);
  return {
    starter: owned ?? [...official, ...defaults].find((s) => s.id === id),
    owned: !!owned,
  };
}

interface EditorBodyProps {
  initialStarter: NoteTypeStarter;
  shouldFork: boolean;
}

function EditorBody({ initialStarter, shouldFork }: Readonly<EditorBodyProps>) {
  const { t } = useTranslation('tools');
  const { data: userLocals, refetch: refetchUserLocals } = useUserLocals();
  const paying = userLocals == null || isPayingUser(userLocals.locals);
  const navigate = useNavigate();
  const [draft, replaceDraft] = useState<NoteTypeStarter>(initialStarter);
  const needsCopy = shouldFork && draft.id === initialStarter.id;
  const [pane, setPane] = useState<Pane>('front');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const revision = useRef(0);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [chatHistory, setChatHistory] = useState<AIChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState<ReactNode>(null);
  const [askingConsent, setAskingConsent] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<{
    instruction: string;
    history: AIChatMessage[];
  } | null>(null);

  useEffect(() => {
    revision.current += 1;
    replaceDraft((current) =>
      current.id === initialStarter.id ? current : initialStarter
    );
  }, [initialStarter]);

  function setDraft(update: React.SetStateAction<NoteTypeStarter>) {
    revision.current += 1;
    setSavedId(null);
    replaceDraft(update);
  }

  const previewSide = (pane === 'back') === flipped ? 'front' : 'back';
  const previewDoc = useMemo(
    () =>
      buildPreviewDocument(
        draft.noteType,
        draft.previewData,
        previewSide,
        'detail'
      ),
    [draft, previewSide]
  );

  const updateNoteType = useCallback(
    (updater: (n: AnkiNoteType) => AnkiNoteType) => {
      setDraft((current) => ({
        ...current,
        noteType: updater(current.noteType),
      }));
    },
    []
  );

  const setQfmt = (value: string) => {
    updateNoteType((n) => ({
      ...n,
      tmpls: n.tmpls.map((t, i) => (i === 0 ? { ...t, qfmt: value } : t)),
    }));
  };
  const setAfmt = (value: string) => {
    updateNoteType((n) => ({
      ...n,
      tmpls: n.tmpls.map((t, i) => (i === 0 ? { ...t, afmt: value } : t)),
    }));
  };
  const setCss = (value: string) => {
    updateNoteType((n) => ({ ...n, css: value }));
  };

  const handleNameChange = (value: string) => {
    setDraft((current) => ({
      ...current,
      name: value,
      noteType: { ...current.noteType, name: value },
    }));
  };

  const handleDescriptionChange = (value: string) => {
    setDraft((current) => ({ ...current, description: value }));
  };

  const handleSave = async () => {
    const submitted = revision.current;
    setSaving(true);
    setSaveError(null);
    try {
      const starterToSave = needsCopy
        ? duplicateStarter(draft, initialStarter.name)
        : draft;
      await saveUserTemplate(starterToSave);
      track('note_type_gallery_used', { action: needsCopy ? 'copy' : 'save' });
      if (needsCopy) {
        // The server owns this copy now. Preserve edits made during the request
        // and use its ID on the next save, even if we cannot navigate yet.
        replaceDraft((current) => {
          if (current.id !== draft.id) return current;
          const name =
            current.name === draft.name ? starterToSave.name : current.name;
          return {
            ...current,
            id: starterToSave.id,
            tags: starterToSave.tags,
            name,
            noteType: { ...current.noteType, name },
          };
        });
      }
      if (submitted !== revision.current) return;
      setSavedId(starterToSave.id);
      if (shouldFork) {
        navigate(`/templates/edit/${encodeURIComponent(starterToSave.id)}`, {
          replace: true,
        });
      }
    } catch {
      setSaveError(t('templates.couldNotSave'));
    } finally {
      setSaving(false);
    }
  };

  const performModify = async (
    instruction: string,
    historyBeforeUser: AIChatMessage[]
  ) => {
    setChatBusy(true);
    setChatError(null);
    setLastAttempt({ instruction, history: historyBeforeUser });
    const before = fingerprintStarter(draft);
    try {
      const result = await aiModifyNoteType(
        draft,
        instruction,
        historyBeforeUser
      );
      const after = fingerprintStarter(result.starter);
      setDraft((current) => ({
        ...current,
        name: result.starter.name,
        description: result.starter.description,
        baseType: result.starter.baseType,
        noteType: result.starter.noteType,
        previewData: result.starter.previewData,
      }));
      const reply =
        before === after
          ? t('templates.nothingChanged')
          : result.reply || t('templates.updated');
      setChatHistory([
        ...historyBeforeUser,
        { role: 'user', content: instruction },
        { role: 'assistant', content: reply },
      ]);
      setLastAttempt(null);
    } catch (error) {
      if (isAiProviderConsentRequired(error)) {
        void refetchUserLocals();
        setAskingConsent(true);
      } else if (isAiProviderUnavailable(error)) {
        setChatError(<AiProviderRefusal />);
        setLastAttempt(null);
      } else {
        setChatError(t('templates.claudeNoResponse'));
      }
    } finally {
      setChatBusy(false);
    }
  };

  const handleSendChat = async () => {
    const instruction = chatInput.trim();
    if (instruction.length === 0 || chatBusy) return;
    const historyBeforeUser = chatHistory;
    setChatInput('');
    setChatHistory([
      ...historyBeforeUser,
      { role: 'user', content: instruction },
    ]);
    await performModify(instruction, historyBeforeUser);
  };

  const handleRetry = async () => {
    if (!lastAttempt || chatBusy) return;
    await performModify(lastAttempt.instruction, lastAttempt.history);
  };

  const handleDeclineConsent = () => {
    setAskingConsent(false);
    if (lastAttempt == null) return;
    setChatHistory(lastAttempt.history);
    setChatInput(lastAttempt.instruction);
    setLastAttempt(null);
  };

  const handleDownload = async () => {
    setDownloading(true);
    setSaveError(null);
    try {
      await downloadTemplate(draft);
    } catch {
      setSaveError(t('templates.couldNotGenerate'));
    } finally {
      setDownloading(false);
    }
  };

  const template = draft.noteType.tmpls[0];
  const activeValueByPane: Record<Pane, string> = {
    front: template.qfmt,
    back: template.afmt,
    css: draft.noteType.css,
  };
  const setActiveValueByPane: Record<Pane, (value: string) => void> = {
    front: setQfmt,
    back: setAfmt,
    css: setCss,
  };
  const activeValue = activeValueByPane[pane];
  const setActiveValue = setActiveValueByPane[pane];
  const activeLanguage: 'html' | 'css' = pane === 'css' ? 'css' : 'html';
  const sideLabel =
    previewSide === 'back' ? t('templates.sideBack') : t('templates.sideFront');

  return (
    <div className={editorStyles.layout}>
      {askingConsent && (
        <ConsentModal
          purpose="noteType"
          providerId={
            parseAiProviderId(userLocals?.aiProviders?.chosen) ?? 'anthropic'
          }
          onAccept={() => {
            setAskingConsent(false);
            void handleRetry();
          }}
          onDismiss={handleDeclineConsent}
        />
      )}
      <Link to="/templates/" className={editorStyles.backLink}>
        <ArrowLeftIcon width={14} height={14} />
        {t('templates.noteTypesBack')}
      </Link>
      <header className={editorStyles.header}>
        <div className={editorStyles.headerLeft}>
          <input
            className={editorStyles.nameInput}
            data-hj-suppress
            value={draft.name}
            onChange={(event) => handleNameChange(event.target.value)}
            placeholder={t('templates.templateNamePlaceholder')}
            aria-label={t('templates.templateNameAria')}
          />
        </div>
        <div className={editorStyles.headerActions}>
          <button
            type="button"
            className={sharedStyles.btnSecondary}
            onClick={handleDownload}
            disabled={downloading}
          >
            <DownloadIcon width={16} height={16} />
            {downloading
              ? t('templates.preparingApkg')
              : t('templates.downloadApkg')}
          </button>
          <SessionCta
            pending={null}
            signedOut={
              <Link
                className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                to="/login?redirect=/templates/"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() =>
                  track('note_type_gallery_used', { action: 'sign_in' })
                }
              >
                {t('templates.signInSave')}
              </Link>
            }
            signedIn={
              <button
                type="button"
                className={sharedStyles.btnPrimary}
                onClick={handleSave}
                disabled={saving || !draft.name.trim()}
              >
                {getSaveLabel(saving, needsCopy, t)}
              </button>
            }
          />
        </div>
      </header>

      {saveError && (
        <p className={editorStyles.error} role="alert">
          {saveError}
        </p>
      )}
      {savedId === draft.id && !saveError && (
        <div className={editorStyles.savedHint} role="status">
          <strong>{t('templates.saved')}</strong>
          {supportsCardOptions(draft) ? (
            <>
              <span>
                {t('templates.useSaved', {
                  style: t('common:cardOptions.templates.names.custom'),
                })}
              </span>
              <Link
                to="/card-options#note-type-options"
                onClick={() =>
                  track('note_type_gallery_used', { action: 'card_options' })
                }
              >
                {t('templates.openOptions')}
              </Link>
            </>
          ) : (
            <span>{t('templates.useInAnki')}</span>
          )}
        </div>
      )}
      <div className={editorStyles.descriptionRow}>
        <input
          className={editorStyles.descriptionInput}
          data-hj-suppress
          value={draft.description}
          onChange={(event) => handleDescriptionChange(event.target.value)}
          placeholder={t('templates.oneLineDesc')}
          aria-label={t('templates.descriptionAria')}
        />
      </div>

      <TemplateSourceLink source={draft.source} />
      <div className={editorStyles.workspace} data-hj-suppress>
        <div className={editorStyles.fieldsSection}>
          <div className={editorStyles.fieldsHeader}>
            <span className={editorStyles.fieldsLabel}>
              {t('templates.fields')}{' '}
              <span className={editorStyles.fieldCount}>
                {draft.noteType.flds.length}
              </span>
            </span>
            <button
              type="button"
              className={`${sharedStyles.btnSecondary} ${sharedStyles.btnInline}`}
              onClick={() => setDraft((current) => addFieldOp(current))}
            >
              {t('templates.addField')}
            </button>
          </div>
          <div className={editorStyles.fieldRow} aria-hidden="true">
            <span>{t('templates.fieldName')}</span>
            <span>{t('templates.fieldPreviewPlaceholder')}</span>
          </div>
          <div className={editorStyles.fieldsList} data-hj-suppress>
            {draft.noteType.flds.map((field, index) => (
              <div key={field.ord} className={editorStyles.fieldRow}>
                <input
                  className={editorStyles.fieldNameInput}
                  value={field.name}
                  onChange={(event) =>
                    setDraft((current) =>
                      renameFieldOp(current, index, event.target.value)
                    )
                  }
                  aria-label={t('templates.fieldNameAria', {
                    index: index + 1,
                  })}
                />
                <input
                  className={editorStyles.fieldPreviewInput}
                  value={draft.previewData[field.name] ?? ''}
                  onChange={(event) =>
                    setDraft((current) =>
                      setPreviewValueOp(current, field.name, event.target.value)
                    )
                  }
                  placeholder={t('templates.fieldPreviewPlaceholder')}
                  aria-label={t('templates.fieldPreviewAria', {
                    index: index + 1,
                  })}
                />
                <button
                  type="button"
                  title={t('templates.removeFieldAria', { index: index + 1 })}
                  className={`${sharedStyles.btnSecondary} ${editorStyles.fieldRemove}`}
                  onClick={() =>
                    setDraft((current) => removeFieldOp(current, index))
                  }
                  disabled={draft.noteType.flds.length <= 1}
                  aria-label={t('templates.removeFieldAria', {
                    index: index + 1,
                  })}
                >
                  <CloseIcon width={17} height={17} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className={editorStyles.editorPane}>
          <div
            className={editorStyles.tabs}
            role="tablist"
            aria-label={t('templates.editPanes')}
          >
            {(['front', 'back', 'css'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={pane === value}
                className={`${editorStyles.tab} ${pane === value ? editorStyles.tabActive : ''}`}
                onClick={() => {
                  setPane(value);
                  setFlipped(false);
                }}
              >
                {value === 'front' && t('templates.front')}
                {value === 'back' && t('templates.back')}
                {value === 'css' && t('templates.paneStyling')}
              </button>
            ))}
          </div>
          <div className={editorStyles.editorBox}>
            <CodeEditor
              language={activeLanguage}
              value={activeValue}
              onChange={setActiveValue}
              ariaLabel={t('templates.editorAria', { pane })}
            />
          </div>
        </div>

        <div className={editorStyles.previewPane}>
          <div className={editorStyles.previewHeader}>
            <span className={editorStyles.previewLabel} aria-live="polite">
              {t('templates.livePreview', { side: sideLabel })}
            </span>
            <button type="button" onClick={() => setFlipped(!flipped)}>
              {previewSide === 'front'
                ? t('templates.showAnswer')
                : t('templates.showFront')}
            </button>
          </div>
          <div className={editorStyles.previewFrameWrap}>
            <PreviewFrame
              previewDocument={previewDoc}
              title={t('templates.livePreview', { side: sideLabel })}
              className={editorStyles.previewFrame}
            />
          </div>
        </div>
        <div className={editorStyles.chatPanel}>
          <div className={editorStyles.previewLabel}>
            {t('templates.askClaude')}
          </div>
          {!paying && <AiUpgradePanel />}
          {paying && (
            <div
              className={editorStyles.chatHistory}
              aria-live="polite"
              aria-atomic="false"
            >
              {chatHistory.length === 0 && !chatBusy && (
                <p className={editorStyles.chatEmpty}>
                  {t('templates.chatEmpty')}
                </p>
              )}
              {chatHistory.map((message, index) => (
                <div
                  // eslint-disable-next-line react/no-array-index-key
                  key={index}
                  className={`${editorStyles.chatBubble} ${message.role === 'user' ? editorStyles.chatBubbleUser : editorStyles.chatBubbleAssistant}`}
                >
                  {message.content}
                </div>
              ))}
              {chatBusy && (
                <div
                  className={`${editorStyles.chatBubble} ${editorStyles.chatBubbleAssistant} ${editorStyles.chatPending}`}
                >
                  {t('templates.thinking')}
                </div>
              )}
            </div>
          )}
          {paying && chatError && (
            <p className={editorStyles.aiError} role="alert">
              {chatError}
              {lastAttempt && (
                <>
                  {' '}
                  <button
                    type="button"
                    className={editorStyles.aiRetryButton}
                    onClick={handleRetry}
                    disabled={chatBusy}
                  >
                    {t('templates.tryAgain')}
                  </button>
                </>
              )}
            </p>
          )}
          {paying && (
            <div className={editorStyles.chatInputRow}>
              <input
                className={editorStyles.chatInput}
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                placeholder={t('templates.chatInputPlaceholder')}
                disabled={chatBusy}
                aria-label={t('templates.askClaude')}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !isImeComposing(event)
                  ) {
                    event.preventDefault();
                    handleSendChat();
                  }
                }}
              />
              <button
                type="button"
                className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                onClick={handleSendChat}
                disabled={chatBusy || chatInput.trim().length === 0}
              >
                {t('templates.send')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface EditorPageProps {
  mode: 'new' | 'edit';
}

export function EditorPage({ mode }: Readonly<EditorPageProps>) {
  const { t } = useTranslation('tools');
  const { id } = useParams<{ id: string }>();
  const [initial, setInitial] = useState<NoteTypeStarter | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shouldFork, setShouldFork] = useState(false);
  const pick = useCallback((item: NoteTypeStarter | BaseType) => {
    setInitial(
      typeof item === 'string'
        ? buildEmptyNoteType(item)
        : duplicateStarter(item)
    );
    setShouldFork(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (mode === 'new') return;
    if (!id) {
      setLoadError(t('templates.missingTemplateId'));
      return;
    }
    setLoadError(null);
    findStarter(id)
      .then(({ starter, owned }) => {
        if (cancelled) return;
        if (!starter) {
          setLoadError(t('templates.templateNotFound'));
          return;
        }
        setShouldFork(!owned);
        setInitial(starter);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError(t('templates.couldNotLoadTemplate'));
      });
    return () => {
      cancelled = true;
    };
  }, [mode, id, t]);

  if (loadError) {
    return (
      <div className={sharedStyles.page}>
        <p className={galleryStyles.error} role="alert">
          {loadError}
        </p>
        <Link to="/templates/" className={sharedStyles.btnSecondary}>
          {t('templates.backToNoteTypes')}
        </Link>
      </div>
    );
  }

  if (mode === 'new' && !initial) {
    return <PresetPicker onPick={pick} />;
  }

  if (!initial) {
    return (
      <div className={sharedStyles.page}>
        <div className={sharedStyles.spinner ?? ''} />
      </div>
    );
  }

  return (
    <>
      <Helmet>
        <title>
          {mode === 'new'
            ? t('templates.newPageTitle')
            : t('templates.editTitle')}{' '}
          | 2anki
        </title>
      </Helmet>
      <EditorBody initialStarter={initial} shouldFork={shouldFork} />
    </>
  );
}

export default EditorPage;
