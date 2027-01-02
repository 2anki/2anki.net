import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import ChatPanel, { type Message } from '../../components/ChatPanel/ChatPanel';
import { del, get, patch } from '../../lib/backend/api';
import { track } from '../../lib/analytics/track';
import styles from './ChatPage.module.css';
import ConversationsSidebar, {
  ConversationSummary,
} from './ConversationsSidebar';
import type { ChatCardTemplate } from '../../lib/chat/templates';
import { CHAT_TEMPLATE_OPTIONS } from '../../lib/chat/templates';

interface ApiConversationsResponse {
  conversations: ConversationSummary[];
}

interface ApiConversationDetailMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  cards?: { front: string; back: string }[];
  contentBefore?: string;
  contentAfter?: string;
  hadAttachments?: boolean;
  deckName?: string;
}

interface ApiConversationDetailResponse {
  id: number;
  title: string;
  draft: string | null;
  templateSlug: string | null;
  createdAt: string;
  updatedAt: string;
  messages: ApiConversationDetailMessage[];
}

interface PanelSeed {
  key: string;
  conversationId: number | null;
  messages: Message[];
  draft: string;
  templateSlug: ChatCardTemplate | null;
  title: string;
}

type PageError =
  | { key: 'page.loadError'; id: number }
  | { key: 'page.renameError' | 'page.deleteError' | 'page.deleteAllError' };

function mergeHistory(
  current: ConversationSummary[],
  incoming: ConversationSummary[]
) {
  const ids = new Set(current.map((chat) => chat.id));
  return [...current, ...incoming.filter((chat) => !ids.has(chat.id))];
}

async function updateSucceeded(request: Promise<Response | null>) {
  try {
    return (await request)?.ok === true;
  } catch {
    return false;
  }
}

export default function ChatPage() {
  const { t } = useTranslation(['chat', 'errors']);
  const [searchParams] = useSearchParams();
  const cameFromUpload = searchParams.get('from') === 'upload';
  const uploadFilename = searchParams.get('filename');
  const prefilledPrompt = cameFromUpload
    ? t('page.prefilledPrompt', {
        filename: uploadFilename ?? t('page.prefilledPromptFallback'),
      })
    : '';

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [historyStatus, setHistoryStatus] = useState<
    'loading' | 'ready' | 'error'
  >('loading');
  const deletedBeforeHistoryLoaded = useRef(new Set<number>());
  const [panelSeed, setPanelSeed] = useState<PanelSeed>({
    key: 'new',
    conversationId: null,
    messages: [],
    draft: prefilledPrompt,
    templateSlug: null,
    title: '',
  });
  const activeConversationId = panelSeed.conversationId;
  const activeTitle =
    conversations.find((c) => c.id === activeConversationId)?.title ??
    panelSeed.title;
  const [error, setError] = useState<PageError | null>(null);
  const selectionRef = useRef(0);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const drawerOpener = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!sidebarOpen) {
      drawerOpener.current?.focus();
      drawerOpener.current = null;
      return;
    }
    const desktop = window.matchMedia?.('(min-width: 1024px)');
    function closeOnDesktop() {
      if (desktop.matches) setSidebarOpen(false);
    }
    desktop?.addEventListener?.('change', closeOnDesktop);
    return () => desktop?.removeEventListener?.('change', closeOnDesktop);
  }, [sidebarOpen]);

  useEffect(() => {
    if (historyStatus !== 'loading') return;
    let cancelled = false;
    get('/api/chat/conversations', { redirect: false })
      .then((data: ApiConversationsResponse | undefined) => {
        if (cancelled) return;
        if (data != null && Array.isArray(data.conversations)) {
          const incoming = data.conversations.filter(
            (chat) => !deletedBeforeHistoryLoaded.current.has(chat.id)
          );
          deletedBeforeHistoryLoaded.current.clear();
          setConversations((current) => mergeHistory(current, incoming));
          setHistoryStatus('ready');
        } else {
          setHistoryStatus('error');
        }
      })
      .catch(() => {
        if (!cancelled) setHistoryStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [historyStatus]);

  function upsertConversation(id: number, title: string): void {
    setConversations((prev) => {
      const updatedAt = new Date().toISOString();
      const existing = prev.find((c) => c.id === id);
      if (existing != null) {
        return [{ ...existing, updatedAt }, ...prev.filter((c) => c.id !== id)];
      }
      if (activeConversationId === id || id == null) return prev;
      return [{ id, title, updatedAt }, ...prev];
    });
  }

  async function handleSelectConversation(id: number) {
    setSidebarOpen(false);
    const selection = ++selectionRef.current;
    setError(null);
    setPendingId(null);
    if (id === activeConversationId) return;
    setPendingId(id);
    const isCurrentSelection = () => selection === selectionRef.current;
    try {
      const data = (await get(`/api/chat/conversations/${id}`, {
        redirect: false,
      })) as ApiConversationDetailResponse | undefined;
      if (!isCurrentSelection()) return;
      if (data?.id !== id || !Array.isArray(data.messages)) {
        setError({ key: 'page.loadError', id });
        return;
      }
      const loaded: Message[] = data.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.cards == null ? {} : { cards: m.cards }),
        ...(m.contentBefore == null ? {} : { contentBefore: m.contentBefore }),
        ...(m.contentAfter == null ? {} : { contentAfter: m.contentAfter }),
        ...(m.hadAttachments == null
          ? {}
          : { hadAttachments: m.hadAttachments }),
        ...(m.deckName == null ? {} : { deckName: m.deckName }),
      }));
      const validSlug = CHAT_TEMPLATE_OPTIONS.find(
        (o) => o.slug === data.templateSlug
      );
      setPanelSeed({
        key: `conv-${selection}`,
        conversationId: id,
        messages: loaded,
        draft: data.draft ?? '',
        templateSlug:
          validSlug == null ? null : (data.templateSlug as ChatCardTemplate),
        title: data.title ?? '',
      });
    } catch {
      if (isCurrentSelection()) setError({ key: 'page.loadError', id });
    } finally {
      if (isCurrentSelection()) setPendingId(null);
    }
  }

  function cancelPendingSelection() {
    selectionRef.current++;
    setPendingId(null);
    setError(null);
  }

  function handleNewConversation() {
    cancelPendingSelection();
    showNewChat();
  }

  function showNewChat() {
    setSidebarOpen(false);
    setPanelSeed({
      key: `new-${selectionRef.current}`,
      conversationId: null,
      messages: [],
      draft: '',
      templateSlug: null,
      title: '',
    });
    setError(null);
  }

  async function handleRenameConversation(id: number, title: string) {
    const previous = conversations.find((c) => c.id === id);
    if (previous == null || previous.title === title) return;
    setError(null);
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title } : c))
    );
    const saved = await updateSucceeded(
      patch(`/api/chat/conversations/${id}`, { title })
    );
    if (saved) return;
    setConversations((current) =>
      current.map((chat) =>
        chat.id === id && chat.title === title
          ? { ...chat, title: previous.title }
          : chat
      )
    );
    setError({ key: 'page.renameError' });
    setSidebarOpen(false);
  }

  async function handleDeleteConversation(id: number) {
    const removed = conversations.filter((c) => c.id === id);
    if (historyStatus !== 'ready') deletedBeforeHistoryLoaded.current.add(id);
    setError(null);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    const anotherChatIsLoading = pendingId != null && pendingId !== id;
    if (id === activeConversationId && anotherChatIsLoading) {
      showNewChat();
    } else if (id === activeConversationId) {
      handleNewConversation();
    } else if (id === pendingId) {
      cancelPendingSelection();
    }
    const deleted = await updateSucceeded(
      del(`/api/chat/conversations/${id}`, { redirect: false })
    );
    if (deleted) return;
    deletedBeforeHistoryLoaded.current.delete(id);
    setConversations((current) =>
      mergeHistory(current, removed).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      )
    );
    setError({ key: 'page.deleteError' });
    setSidebarOpen(false);
  }

  async function handleDeleteAllConversations() {
    const previous = conversations;
    setConversations([]);
    handleNewConversation();
    const deleted = await updateSucceeded(
      del('/api/chat/conversations', { redirect: false })
    );
    if (deleted) {
      track('chat_all_conversations_deleted', { count: previous.length });
      return;
    }
    setConversations((current) => mergeHistory(current, previous));
    setError({ key: 'page.deleteAllError' });
  }

  return (
    <div className={styles.layout} data-hj-suppress>
      <ConversationsSidebar
        conversations={conversations}
        historyStatus={historyStatus}
        onRetry={() => setHistoryStatus('loading')}
        pendingId={pendingId}
        activeId={activeConversationId}
        onSelect={handleSelectConversation}
        onNew={handleNewConversation}
        onRename={handleRenameConversation}
        onDelete={handleDeleteConversation}
        onDeleteAll={handleDeleteAllConversations}
        isOpen={sidebarOpen}
        onClose={closeSidebar}
      />
      <div className={styles.container} inert={sidebarOpen}>
        <div className={styles.mobileBar}>
          <button
            type="button"
            className={styles.mobileBarBtn}
            onClick={(event) => {
              drawerOpener.current = event.currentTarget;
              setSidebarOpen(true);
            }}
            aria-haspopup="dialog"
            aria-expanded={sidebarOpen}
            aria-controls="conversations-sidebar"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 11a9 9 0 1 1 2.5 7.25M3 5v6h6M12 7v5l3 2" />
            </svg>
            {t('page.pastChats')}
          </button>
          <button
            type="button"
            className={styles.mobileBarNew}
            onClick={handleNewConversation}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M8 2v12M2 8h12" />
            </svg>
            {t('page.newChat')}
          </button>
        </div>
        {pendingId != null && (
          <div role="status" className={styles.loading}>
            {t('errors:skeleton.loading')}
          </div>
        )}
        {error != null && (
          <div role="alert" className={styles.error}>
            {t(error.key)}
            {error.key === 'page.loadError' && (
              <button
                type="button"
                onClick={() => handleSelectConversation(error.id)}
              >
                {t('composer.retry')}
              </button>
            )}
          </div>
        )}
        <ChatPanel
          key={panelSeed.key}
          initialPrompt={panelSeed.draft}
          cameFromUpload={cameFromUpload && panelSeed.key === 'new'}
          initialConversationId={panelSeed.conversationId}
          initialMessages={panelSeed.messages}
          initialTemplateSlug={panelSeed.templateSlug}
          initialTitle={activeTitle}
          onConversationCreated={(id, title) => {
            upsertConversation(id, title);
            setPanelSeed((current) =>
              current.key === panelSeed.key
                ? { ...current, conversationId: id }
                : current
            );
          }}
          onConversationNotFound={() => {
            setPanelSeed((current) =>
              current.key === panelSeed.key
                ? { ...current, conversationId: null, title: '' }
                : current
            );
          }}
          onMessageSent={cancelPendingSelection}
        />
      </div>
    </div>
  );
}
