import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import CheckIcon from '../../../components/icons/CheckIcon';
import ChevronRightIcon from '../../../components/icons/ChevronRightIcon';
import pickerStyles from '../../../components/LanguagePicker/LanguagePicker.module.css';
import {
  aiProviderCompany,
  aiProviderProductName,
  offeredAiProviderIds,
  parseAiProviderId,
  type AiProviderId,
  type AiProvidersSession,
} from '../../../lib/aiProvider/aiProviders';
import { track } from '../../../lib/analytics/track';
import type { SetAiProviderResult } from '../../../lib/backend/Backend';
import type { getUserLocals } from '../../../lib/backend/getUserLocals';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import choices from './PreferenceChoices.module.css';
import styles from './AiProviderPicker.module.css';

type UserLocals = Awaited<ReturnType<typeof getUserLocals>>;
type SaveState =
  | { status: 'idle' }
  | { status: 'saving' | SetAiProviderResult; id: AiProviderId };

// The session is shared across routes. A save remains relevant after navigation
// until a later save for that session actually succeeds.
const providerSaves = new WeakMap<
  QueryClient,
  { userId: number; started: number; confirmed: number }
>();

function startProviderSave(client: QueryClient, userId: number) {
  let saves = providerSaves.get(client);
  if (saves?.userId !== userId) {
    saves = { userId, started: 0, confirmed: 0 };
    providerSaves.set(client, saves);
  }
  saves.started += 1;
  return { saves, order: saves.started };
}

const ARROW_STEPS = new Map<string, number>([
  ['ArrowDown', 1],
  ['ArrowRight', 1],
  ['ArrowUp', -1],
  ['ArrowLeft', -1],
]);

interface AiProviderPickerProps {
  userId: number;
  aiProviders: AiProvidersSession | null | undefined;
}

function storedChoiceIsGone(
  stored: AiProviderId | null,
  offered: AiProviderId[]
): boolean {
  return stored != null && !offered.includes(stored);
}

export function aiProviderPickerShown(
  aiProviders: AiProvidersSession | null | undefined
): boolean {
  const offered = offeredAiProviderIds(aiProviders);
  const stored = parseAiProviderId(aiProviders?.chosen);
  return offered.length >= 2 || storedChoiceIsGone(stored, offered);
}

export function AiProviderPicker({
  aiProviders,
  userId,
}: Readonly<AiProviderPickerProps>) {
  const { t } = useTranslation('account');
  const queryClient = useQueryClient();
  const offered = offeredAiProviderIds(aiProviders);
  const stored = parseAiProviderId(aiProviders?.chosen);
  const [showDetails, setShowDetails] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const titleId = useId();
  const detailsId = useId();
  const saving = saveState.status === 'saving';
  const optionRefs = useRef(new Map<AiProviderId, HTMLButtonElement>());

  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    if (saveState.status !== 'saved') return;
    const timer = setTimeout(() => setSaveState({ status: 'idle' }), 3500);
    return () => clearTimeout(timer);
  }, [saveState]);

  const current = storedChoiceIsGone(stored, offered)
    ? null
    : (stored ?? 'anthropic');

  const saved = saveState.status === 'saved' && saveState.id === current;
  // A later read can confirm a choice that failed here, for example when
  // the provider returns and the user selects it in another tab.
  if (
    (saveState.status === 'not_offered' || saveState.status === 'failed') &&
    saveState.id === current
  ) {
    setSaveState({ status: 'idle' });
  }

  // The refreshed list can lose its last alternative on refusal or recovery.
  // Keep the outcome visible even after the controls go away.
  if (!aiProviderPickerShown(aiProviders)) {
    if (current == null || !offered.includes(current)) return null;
    if (!saved && saveState.status !== 'not_offered') return null;
    return (
      <div role="status" className={pickerStyles.rowDescription}>
        {t(saved ? 'aiProvider.saved' : 'aiProvider.withdrawn', {
          provider: aiProviderCompany(current),
        })}
      </div>
    );
  }

  const choose = async (id: AiProviderId) => {
    if (id === current || saving) return;
    const { saves, order } = startProviderSave(queryClient, userId);
    setSaveState({ status: 'saving', id });
    const result = await get2ankiApi()
      .setAiProvider(id)
      .catch(() => 'failed' as const);
    if (active.current) setSaveState({ status: result, id });
    if (
      providerSaves.get(queryClient) !== saves ||
      order < saves.confirmed ||
      queryClient.getQueryData<UserLocals>(['userLocals'])?.user?.id !== userId
    ) {
      // Let the server settle the session without applying this stale response.
      queryClient.invalidateQueries({ queryKey: ['userLocals'] });
      return;
    }
    if (result === 'failed') return;
    if (result === 'saved') {
      saves.confirmed = order;
      // A previous refresh can finish during the PUT. Apply the successful
      // choice to the latest session before revalidating it, even on a slow GET.
      queryClient.setQueryData<UserLocals>(['userLocals'], (session) => {
        if (session?.user?.id !== userId) return;
        // A partial user-locals response can lack the provider list. The
        // successful PUT confirms this choice, but no other available options.
        return {
          ...session,
          aiProviders: {
            offered: session.aiProviders?.offered ?? [id],
            chosen: id,
          },
        };
      });
      track('ai_provider_selected', { provider: id });
    }
    queryClient.invalidateQueries({ queryKey: ['userLocals'] });
  };

  const tabStop = current ?? offered[0];

  const moveWithArrow = (event: KeyboardEvent, index: number) => {
    const step = ARROW_STEPS.get(event.key);
    if (step == null) return;
    event.preventDefault();
    if (saving) return;
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const offset =
      horizontal && document.documentElement.dir === 'rtl' ? -step : step;
    const next = offered[(index + offset + offered.length) % offered.length];
    optionRefs.current.get(next)?.focus();
    choose(next);
  };

  const statusText = () => {
    if (saving) return t('aiProvider.saving');
    if (saved) {
      return t('aiProvider.saved', { provider: aiProviderCompany(current) });
    }
    if (saveState.status === 'not_offered') return t('aiProvider.notOffered');
    if (saveState.status === 'failed') return t('aiProvider.saveFailed');
    if (current == null) return t('aiProvider.storedGone');
    return t('aiProvider.current', { provider: aiProviderCompany(current) });
  };

  const hasError =
    !saving &&
    (current == null ||
      saveState.status === 'failed' ||
      saveState.status === 'not_offered');

  return (
    <div>
      <div className={pickerStyles.labeledRow}>
        <div>
          <div className={styles.heading}>
            <h3 id={titleId} className={pickerStyles.rowLabel}>
              {t('aiProvider.title')}
            </h3>
            {saved && (
              <span aria-hidden="true" className={styles.saved}>
                {t('aiProvider.savedLabel')}
              </span>
            )}
          </div>
          <p className={pickerStyles.rowDescription}>
            {t('aiProvider.description')}
          </p>
          {offered.length > 0 && (
            <button
              className={styles.detailsButton}
              type="button"
              aria-expanded={showDetails}
              aria-controls={detailsId}
              onClick={() => setShowDetails((shown) => !shown)}
            >
              {t('aiProvider.details')}
              <ChevronRightIcon width={16} height={16} />
            </button>
          )}
        </div>
        {offered.length > 0 && (
          <div
            id={detailsId}
            className={`${choices.actions} ${showDetails ? styles.expanded : styles.options}`}
            role="radiogroup"
            aria-labelledby={titleId}
            aria-busy={saving}
          >
            {offered.map((id, index) => (
              <button
                key={id}
                ref={(element) => {
                  if (element == null) optionRefs.current.delete(id);
                  else optionRefs.current.set(id, element);
                }}
                type="button"
                className={choices.button}
                role="radio"
                aria-checked={id === current}
                aria-disabled={saving}
                aria-label={aiProviderProductName(id)}
                aria-describedby={`${detailsId}-${id}`}
                tabIndex={id === tabStop ? 0 : -1}
                onClick={() => choose(id)}
                onKeyDown={(event) => moveWithArrow(event, index)}
              >
                <span className={styles.indicator} aria-hidden="true">
                  {saving && saveState.id === id && (
                    <span className={styles.spinner} />
                  )}
                  {current === id && <CheckIcon width={16} height={16} />}
                </span>
                <span>{aiProviderProductName(id)}</span>
                <span
                  className={styles.detail}
                  id={`${detailsId}-${id}`}
                  hidden={!showDetails}
                >
                  {t(`aiProvider.detail.${id}`)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <p role="status" className={hasError ? styles.error : choices.status}>
        {statusText()}
      </p>
    </div>
  );
}
