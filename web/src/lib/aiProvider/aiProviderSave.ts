import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { get2ankiApi } from '../backend/get2ankiApi';
import { track } from '../analytics/track';
import { getUserLocals } from '../backend/getUserLocals';
import { turnOffUploadAi } from '../data_layer/aiChoice';
import {
  currentAiProviderId,
  type AiProviderId,
  type AiProvidersSession,
} from './aiProviders';
import { keepAiProviderChoice, turnAiOff } from './keepAiProviderChoice';

export type AiProviderSaveResult =
  | { state: 'saved'; provider: AiProviderId }
  | { state: 'not_offered' | 'failed' | 'failed_ai_off' | 'superseded' };

const LONGEST_SAVE_WAIT_MS = 15_000;

const pending = new Set<Promise<AiProviderSaveResult>>();
const listeners = new Set<() => void>();

interface SessionSaves {
  userId: number | undefined;
  started: number;
  confirmed: number;
}

const savesBySession = new WeakMap<QueryClient, SessionSaves>();

function notifyListeners(): void {
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function aiProviderSaving(): boolean {
  return pending.size > 0;
}

export function useAiProviderSaving(): boolean {
  return useSyncExternalStore(subscribe, aiProviderSaving);
}

async function everySaveSettled(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled(pending);
}

export async function aiProviderSaveSettled(): Promise<void> {
  let waited: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<'stalled'>((resolve) => {
    waited = setTimeout(() => resolve('stalled'), LONGEST_SAVE_WAIT_MS);
  });
  const outcome = await Promise.race([everySaveSettled(), stalled]);
  clearTimeout(waited);
  if (outcome === 'stalled') turnOffUploadAi();
}

function cachedUserId(queryClient: QueryClient): number | undefined {
  return queryClient.getQueryData<{ user?: { id: number } }>(['userLocals'])
    ?.user?.id;
}

function startSave(queryClient: QueryClient) {
  const userId = cachedUserId(queryClient);
  let saves = savesBySession.get(queryClient);
  if (saves == null || saves.userId !== userId) {
    saves = { userId, started: 0, confirmed: 0 };
    savesBySession.set(queryClient, saves);
  }
  saves.started += 1;
  return { saves, order: saves.started };
}

async function resultOfUnclearSave(
  userId: number | undefined,
  before: AiProviderId
): Promise<AiProviderSaveResult> {
  const session = await getUserLocals().catch(() => null);
  if (session?.aiProviders == null || session.user?.id !== userId) {
    return { state: 'failed_ai_off' };
  }
  const provider = currentAiProviderId(session.aiProviders);
  return provider === before
    ? { state: 'failed' }
    : { state: 'saved', provider };
}

async function save(
  queryClient: QueryClient,
  before: AiProviderId,
  requested: AiProviderId
): Promise<AiProviderSaveResult> {
  const { saves, order } = startSave(queryClient);
  const answer = await get2ankiApi()
    .setAiProvider(requested)
    .catch(() => 'failed' as const);
  if (answer === 'not_offered') {
    queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    return { state: 'not_offered' };
  }
  const result: AiProviderSaveResult =
    answer === 'failed'
      ? await resultOfUnclearSave(saves.userId, before)
      : { state: 'saved', provider: requested };

  const superseded =
    savesBySession.get(queryClient) !== saves ||
    order < saves.confirmed ||
    cachedUserId(queryClient) !== saves.userId;
  if (superseded) {
    turnAiOff(queryClient);
    queryClient.invalidateQueries({ queryKey: ['userLocals'] });
    return { state: 'superseded' };
  }
  if (result.state === 'failed_ai_off') turnAiOff(queryClient);
  if (result.state === 'saved') {
    saves.confirmed = order;
    keepAiProviderChoice(queryClient, result.provider);
    if (result.provider === requested) {
      track('ai_provider_selected', { provider: requested });
    }
  }
  return result;
}

export function saveAiProvider(
  queryClient: QueryClient,
  session: AiProvidersSession | null | undefined,
  provider: AiProviderId
): Promise<AiProviderSaveResult> {
  let longestWait: ReturnType<typeof setTimeout> | undefined;
  const unanswered = new Promise<AiProviderSaveResult>((resolve) => {
    longestWait = setTimeout(() => {
      turnAiOff(queryClient);
      queryClient.invalidateQueries({ queryKey: ['userLocals'] });
      resolve({ state: 'failed_ai_off' });
    }, LONGEST_SAVE_WAIT_MS);
  });
  const saving = Promise.race([
    save(queryClient, currentAiProviderId(session), provider),
    unanswered,
  ]).finally(() => {
    clearTimeout(longestWait);
    pending.delete(saving);
    notifyListeners();
  });
  pending.add(saving);
  notifyListeners();
  return saving;
}
