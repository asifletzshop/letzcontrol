import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FilePenLine, FolderPlus } from 'lucide-react';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Spinner } from '../components/Feedback';
import { useToast } from '../components/Toast';
import { FolderSidebar } from '../components/mail/FolderSidebar';
import { MessageList } from '../components/mail/MessageList';
import { MessageReader } from '../components/mail/MessageReader';
import { ComposeModal } from '../components/mail/ComposeModal';
import { MailSettingsModal } from '../components/mail/MailSettingsModal';
import { MailAccountsModal } from '../components/mail/MailAccountsModal';
import { ContactsModal } from '../components/mail/ContactsModal';
import { LabelsModal } from '../components/mail/LabelsModal';
import type { BulkAction, ComposeSeed, MailFilter } from '../components/mail/types';
import { useDebouncedValue } from '../lib/hooks';
import { useRealtime } from '../lib/realtime';
import { ApiError, apiDelete, apiGet, apiPost } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import type {
  Attachment,
  DriveItem,
  EmailAddress,
  FoldersResponse,
  Label,
  MailFolder,
  MessageFull,
  MessageLabel,
  MessageResponse,
  MessagesResponse,
  MessageSummary,
  SendResponse,
  StorageSummary,
} from '../lib/types';
import {
  addressLabel,
  addressName,
  addressesToInput,
  escapeHtml,
  formatFullDate,
  isEditableTarget,
  sanitizeRichHtml,
} from '../lib/utils';

type ConfirmState =
  | { kind: 'empty-trash' }
  | { kind: 'delete-forever'; ids: number[] }
  | { kind: 'delete-folder'; folder: MailFolder };

interface ComposeState {
  seed: ComposeSeed;
  sessionId: number;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

function stripSubjectPrefixes(subject: string): string {
  return subject.replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, '');
}

function buildQuotedHtml(message: MessageFull, mode: 'reply' | 'replyAll' | 'forward'): string {
  const body = sanitizeRichHtml(message.bodyHtml || '');
  if (mode === 'forward') {
    const header = [
      `<strong>From:</strong> ${escapeHtml(addressLabel(message.from))}`,
      `<strong>Date:</strong> ${escapeHtml(formatFullDate(message.createdAt))}`,
      `<strong>Subject:</strong> ${escapeHtml(message.subject)}`,
      `<strong>To:</strong> ${escapeHtml(message.to.map(addressLabel).join(', '))}`,
    ].join('<br>');
    return `<p><br></p><p>---------- Forwarded message ----------</p><p>${header}</p><blockquote>${body}</blockquote>`;
  }
  return `<p><br></p><p>On ${escapeHtml(formatFullDate(message.createdAt))}, ${escapeHtml(
    addressName(message.from)
  )} &lt;${escapeHtml(message.from.email)}&gt; wrote:</p><blockquote>${body}</blockquote>`;
}

export function MailPage() {
  const { user, mailMode } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [foldersData, setFoldersData] = useState<FoldersResponse | null>(null);
  const [activeKey, setActiveKey] = useState<string>(() => searchParams.get('folder') || 'inbox');
  const [filter, setFilter] = useState<MailFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebouncedValue(searchInput, 280);

  const [listData, setListData] = useState<MessagesResponse | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [activeMessageId, setActiveMessageId] = useState<number | null>(null);
  const [message, setMessage] = useState<MessageFull | null>(null);
  const [messageLoading, setMessageLoading] = useState(false);
  const [messageError, setMessageError] = useState<string | null>(null);
  const [savingAttachmentId, setSavingAttachmentId] = useState<number | null>(null);

  const [storage, setStorage] = useState<StorageSummary | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [labels, setLabels] = useState<Label[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);

  const [compose, setCompose] = useState<ComposeState | null>(null);
  const composeSeq = useRef(0);
  const driveHandledRef = useRef<string | null>(null);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderError, setNewFolderError] = useState<string | null>(null);
  const [newFolderBusy, setNewFolderBusy] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const listRequestRef = useRef(0);
  const messageRequestRef = useRef(0);
  const pageRef = useRef(1);

  // ---------------------------------------------------------------------------
  // Derived folder info
  // ---------------------------------------------------------------------------

  const folders = foldersData?.folders ?? [];
  const folderByKey = useMemo(() => new Map(folders.map((folder) => [folder.key, folder])), [folders]);
  const folderByRole = useMemo(() => new Map(folders.map((folder) => [folder.role, folder])), [folders]);
  const activeFolder = folderByKey.get(activeKey) ?? null;
  const activeLabelId = activeKey.startsWith('label:') ? Number(activeKey.slice(6)) || null : null;
  const activeLabel = activeLabelId != null ? labels.find((label) => label.id === activeLabelId) ?? null : null;
  const folderTitle =
    activeLabelId != null
      ? activeLabel?.name ?? 'Label'
      : activeKey === 'starred'
        ? 'Starred'
        : activeFolder
          ? activeFolder.role === 'inbox'
            ? 'Inbox'
            : activeFolder.name
          : 'Inbox';
  const draftsFolder = folderByRole.get('drafts') ?? null;

  // ---------------------------------------------------------------------------
  // Data loading
  // ---------------------------------------------------------------------------

  const refreshFolders = useCallback(async () => {
    try {
      const data = await apiGet<FoldersResponse>('/mail/folders');
      setFoldersData(data);
    } catch {
      /* keep previous counts on a failed background refresh */
    }
  }, []);

  const refreshStorage = useCallback(async () => {
    try {
      const data = await apiGet<{ storage: StorageSummary }>('/drive/storage');
      setStorage(data.storage);
    } catch {
      /* storage card is optional */
    }
  }, []);

  const refreshLabels = useCallback(async (): Promise<Label[] | null> => {
    try {
      const data = await apiGet<{ labels: Label[] }>('/mail/labels');
      setLabels(data.labels);
      return data.labels;
    } catch {
      /* keep previous labels on a failed refresh */
      return null;
    }
  }, []);

  const fetchPage = useCallback(
    async (options: { page: number; append?: boolean; silent?: boolean; quiet?: boolean }) => {
      const { page, append = false, silent = false, quiet = false } = options;
      const requestId = ++listRequestRef.current;
      if (append) setLoadingMore(true);
      else if (!silent) {
        setListLoading(true);
        setListError(null);
      }
      if (silent && !quiet) setRefreshing(true);

      try {
        const params = new URLSearchParams({
          folder: activeLabelId != null ? 'label' : activeKey,
          filter,
          page: String(page),
          limit: '30',
        });
        if (activeLabelId != null) params.set('label', String(activeLabelId));
        if (search.trim()) params.set('search', search.trim());
        const data = await apiGet<MessagesResponse>(`/mail/messages?${params.toString()}`);
        if (requestId !== listRequestRef.current) return;
        setListData((previous) => {
          if (!append || !previous) return data;
          const seen = new Set(previous.items.map((item) => item.id));
          return { ...data, items: [...previous.items, ...data.items.filter((item) => !seen.has(item.id))] };
        });
        pageRef.current = page;
        setListError(null);
      } catch (err) {
        if (requestId !== listRequestRef.current) return;
        if (err instanceof ApiError && err.status === 404 && activeKey !== 'inbox') {
          setActiveKey('inbox');
          return;
        }
        if (!silent) {
          setListError(errorMessage(err));
          if (!append) setListData(null);
        }
      } finally {
        if (requestId === listRequestRef.current) {
          setListLoading(false);
          setLoadingMore(false);
          setRefreshing(false);
        }
      }
    },
    [activeKey, activeLabelId, filter, search]
  );

  // Keep a ref to the latest fetchPage so delayed refreshes (debounced realtime
  // events, post-send sync) always read the folder/filter the user is on now.
  const fetchPageRef = useRef(fetchPage);
  fetchPageRef.current = fetchPage;

  const closeReader = useCallback(() => {
    messageRequestRef.current += 1;
    setActiveMessageId(null);
    setMessage(null);
    setMessageError(null);
    setMessageLoading(false);
  }, []);

  const syncAll = useCallback(async () => {
    await Promise.all([
      refreshFolders(),
      refreshLabels(),
      fetchPageRef.current({ page: 1, silent: true, quiet: true }),
      refreshStorage(),
    ]);
  }, [refreshFolders, refreshLabels, refreshStorage]);

  // Initial folders + labels + storage.
  useEffect(() => {
    void refreshFolders();
    void refreshLabels();
    void refreshStorage();
  }, [refreshFolders, refreshLabels, refreshStorage]);

  // Reload the list whenever the folder, filter or debounced search changes.
  useEffect(() => {
    setSelectedIds(new Set());
    setActiveMessageId(null);
    setMessage(null);
    setMessageError(null);
    setMessageLoading(false);
    messageRequestRef.current += 1;
    void fetchPage({ page: 1 });
  }, [activeKey, filter, search, fetchPage]);

  // Light background polling for new mail.
  const pollRef = useRef<() => void>(() => {});
  pollRef.current = () => {
    if (document.querySelector('.modal-backdrop')) return;
    void refreshFolders();
    if (pageRef.current === 1) void fetchPage({ page: 1, silent: true, quiet: true });
  };
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') pollRef.current();
    };
    const interval = window.setInterval(tick, 30000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', tick);
    };
  }, []);

  useEffect(() => {
    const unread = foldersData?.unreadTotal ?? 0;
    document.title = `${unread > 0 ? `(${unread}) ` : ''}Mail · LetzMail`;
    return () => {
      document.title = 'LetzMail — Mail & Drive';
    };
  }, [foldersData?.unreadTotal]);

  // Real-time refresh when mail changes elsewhere (another tab, the scheduler,
  // an IMAP sync or an incoming message).
  const realtimeTimerRef = useRef<number | null>(null);
  const scheduleRealtimeRefresh = useCallback(() => {
    if (realtimeTimerRef.current != null) window.clearTimeout(realtimeTimerRef.current);
    realtimeTimerRef.current = window.setTimeout(() => {
      realtimeTimerRef.current = null;
      void refreshFolders();
      void refreshLabels();
      if (document.querySelector('.modal-backdrop')) return;
      if (pageRef.current === 1) void fetchPageRef.current({ page: 1, silent: true, quiet: true });
    }, 220);
  }, [refreshFolders, refreshLabels]);
  useEffect(
    () => () => {
      if (realtimeTimerRef.current != null) window.clearTimeout(realtimeTimerRef.current);
    },
    []
  );
  // Drop any pending debounced refresh when the user changes folder/filter/search.
  useEffect(() => {
    if (realtimeTimerRef.current != null) {
      window.clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = null;
    }
  }, [activeKey, filter, search]);
  useRealtime('mail:changed', () => scheduleRealtimeRefresh());
  useRealtime('mail:new', () => scheduleRealtimeRefresh());
  useRealtime('drive:changed', () => {
    void refreshStorage();
  });

  // ---------------------------------------------------------------------------
  // Opening messages & drafts
  // ---------------------------------------------------------------------------

  const openDraft = useCallback(
    async (id: number) => {
      try {
        const response = await apiGet<MessageResponse>(`/mail/messages/${id}`);
        const draft = response.message;
        composeSeq.current += 1;
        setCompose({
          sessionId: composeSeq.current,
          seed: {
            mode: 'draft',
            draftId: draft.id,
            to: addressesToInput(draft.to),
            cc: addressesToInput(draft.cc),
            bcc: addressesToInput(draft.bcc),
            subject: draft.subject === '(no subject)' ? '' : draft.subject,
            html: draft.bodyHtml || '',
            attachments: draft.attachments,
          },
        });
      } catch (err) {
        toast(errorMessage(err), { tone: 'error' });
      }
    },
    [toast]
  );

  const openMessage = useCallback(
    async (summary: MessageSummary) => {
      const isDraft = draftsFolder != null && summary.folderId === draftsFolder.id;
      if (isDraft) {
        void openDraft(summary.id);
        return;
      }
      setDrawerOpen(false);
      setActiveMessageId(summary.id);
      setMessage(null);
      setMessageError(null);
      setMessageLoading(true);
      const requestId = ++messageRequestRef.current;
      try {
        const response = await apiGet<MessageResponse>(`/mail/messages/${summary.id}`);
        if (requestId !== messageRequestRef.current) return;
        setMessage(response.message);
        if (response.wasUnread) {
          setListData((previous) =>
            previous
              ? {
                  ...previous,
                  items: previous.items.map((item) =>
                    item.id === summary.id ? { ...item, isRead: true } : item
                  ),
                }
              : previous
          );
          void refreshFolders();
        }
      } catch (err) {
        if (requestId === messageRequestRef.current) {
          setMessageError(errorMessage(err));
        }
      } finally {
        if (requestId === messageRequestRef.current) setMessageLoading(false);
      }
    },
    [draftsFolder, openDraft, refreshFolders]
  );

  const retryOpenMessage = useCallback(() => {
    if (activeMessageId == null) return;
    const summary = listData?.items.find((item) => item.id === activeMessageId);
    if (summary) void openMessage(summary);
  }, [activeMessageId, listData, openMessage]);

  // ---------------------------------------------------------------------------
  // Message actions
  // ---------------------------------------------------------------------------

  const starMessage = async (summary: MessageSummary) => {
    const next = !summary.isStarred;
    setListData((previous) =>
      previous
        ? {
            ...previous,
            items: previous.items.map((item) =>
              item.id === summary.id ? { ...item, isStarred: next } : item
            ),
          }
        : previous
    );
    if (message?.id === summary.id) setMessage({ ...message, isStarred: next });
    try {
      await apiPost(`/mail/messages/${summary.id}/star`, { starred: next });
      void refreshFolders();
      if (activeKey === 'starred' || filter === 'starred') {
        void fetchPage({ page: 1, silent: true, quiet: true });
      }
    } catch (err) {
      setListData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((item) =>
                item.id === summary.id ? { ...item, isStarred: !next } : item
              ),
            }
          : previous
      );
      if (message?.id === summary.id) setMessage({ ...message, isStarred: !next });
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const starCurrentMessage = () => {
    if (!message) return;
    const summary: MessageSummary = {
      id: message.id,
      folderId: message.folderId,
      from: message.from,
      to: message.to,
      subject: message.subject,
      preview: message.preview,
      isRead: message.isRead,
      isStarred: message.isStarred,
      hasAttachments: message.hasAttachments,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    };
    void starMessage(summary);
  };

  const moveMessage = async (
    action: 'archive' | 'trash' | 'restore' | 'move',
    folderId?: number
  ) => {
    if (!message) return;
    const current = message;
    if (action === 'archive') {
      const archive = folderByRole.get('archive');
      if (!archive) return;
      folderId = archive.id;
      action = 'move';
    }
    if (action === 'trash') {
      const trash = folderByRole.get('trash');
      if (!trash) return;
      folderId = trash.id;
      action = 'move';
    }
    if (action === 'restore') {
      const inbox = folderByRole.get('inbox');
      if (!inbox) return;
      folderId = inbox.id;
      action = 'move';
    }
    if (folderId == null) return;
    try {
      await apiPost(`/mail/messages/${current.id}/move`, { folderId });
      if (activeMessageId === current.id) closeReader();
      const destination = folders.find((folder) => folder.id === folderId);
      const label =
        destination?.role === 'trash'
          ? 'Moved to Trash'
          : destination?.role === 'archive'
            ? 'Message archived'
            : destination?.role === 'inbox'
              ? 'Moved to Inbox'
              : `Moved to ${destination?.name ?? 'folder'}`;
      const previousFolderId = current.folderId;
      toast(label, {
        tone: 'success',
        action: {
          label: 'Undo',
          onClick: () => {
            void (async () => {
              try {
                await apiPost(`/mail/messages/${current.id}/move`, { folderId: previousFolderId });
                toast('Move undone.', { tone: 'info' });
                await syncAll();
              } catch (err) {
                toast(errorMessage(err), { tone: 'error' });
              }
            })();
          },
        },
      });
      await syncAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const markCurrentUnread = async () => {
    if (!message) return;
    const id = message.id;
    try {
      await apiPost(`/mail/messages/${id}/read`, { read: false });
      setListData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((item) =>
                item.id === id ? { ...item, isRead: false } : item
              ),
            }
          : previous
      );
      closeReader();
      toast('Marked as unread', { tone: 'success' });
      void refreshFolders();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const toggleMessageLabel = async (labelId: number, add: boolean) => {
    if (!message) return;
    const current = message;
    const currentIds = (current.labels ?? []).map((label) => label.id);
    const nextIds = add
      ? Array.from(new Set([...currentIds, labelId]))
      : currentIds.filter((id) => id !== labelId);
    try {
      const result = await apiPost<{ labels: MessageLabel[] }>(`/mail/messages/${current.id}/labels`, {
        labelIds: nextIds,
      });
      const nextLabels = result.labels ?? [];
      setMessage((previous) =>
        previous && previous.id === current.id ? { ...previous, labels: nextLabels } : previous
      );
      setListData((previous) =>
        previous
          ? {
              ...previous,
              items: previous.items.map((item) =>
                item.id === current.id ? { ...item, labels: nextLabels } : item
              ),
            }
          : previous
      );
      const label = labels.find((entry) => entry.id === labelId);
      toast(
        add ? `Label${label ? ` “${label.name}”` : ''} added.` : `Label${label ? ` “${label.name}”` : ''} removed.`,
        { tone: 'success' }
      );
      void refreshLabels();
      if (activeLabelId != null) void fetchPage({ page: 1, silent: true, quiet: true });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const cancelScheduled = async (summary: MessageSummary) => {
    try {
      await apiDelete(`/mail/scheduled/${summary.id}`);
      toast('Scheduled send cancelled — the message is back in Drafts.', { tone: 'success' });
      await syncAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const saveAttachmentToDrive = async (attachment: Attachment) => {
    if (savingAttachmentId != null) return;
    setSavingAttachmentId(attachment.id);
    try {
      const result = await apiPost<{ item: DriveItem; storage: StorageSummary }>(
        `/drive/from-attachment/${attachment.id}`,
        {}
      );
      setStorage(result.storage);
      toast(`Saved “${attachment.name}” to LetzMail Drive.`, {
        tone: 'success',
        action: { label: 'Open Drive', onClick: () => navigate('/drive') },
      });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setSavingAttachmentId(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Reply / forward / compose
  // ---------------------------------------------------------------------------

  const openNewCompose = useCallback(() => {
    composeSeq.current += 1;
    setDrawerOpen(false);
    setCompose({ sessionId: composeSeq.current, seed: { mode: 'new' } });
  }, []);

  const handleReply = async (mode: 'reply' | 'replyAll' | 'forward') => {
    if (!message) return;
    const current = message;
    const subjectBase = current.subject || '';
    if (mode === 'forward') {
      try {
        let cloned: Attachment[] = [];
        if (current.attachments.length > 0) {
          const response = await apiPost<{ attachments: Attachment[] }>('/mail/attachments/clone', {
            ids: current.attachments.map((attachment) => attachment.id),
          });
          cloned = response.attachments;
        }
        composeSeq.current += 1;
        setCompose({
          sessionId: composeSeq.current,
          seed: {
            mode: 'forward',
            subject: `Fwd: ${stripSubjectPrefixes(subjectBase) || '(no subject)'}`,
            html: buildQuotedHtml(current, 'forward'),
            attachments: cloned,
          },
        });
      } catch (err) {
        toast(errorMessage(err), { tone: 'error' });
      }
      return;
    }

    const me = user?.email.toLowerCase() ?? '';
    const toList: EmailAddress[] = [current.from];
    const ccList: EmailAddress[] = [];
    if (mode === 'replyAll') {
      const seen = new Set([current.from.email.toLowerCase(), me]);
      for (const address of [...current.to, ...current.cc]) {
        const key = address.email.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        ccList.push(address);
      }
    }
    const subject = /^re:/i.test(subjectBase.trim()) ? subjectBase : `Re: ${subjectBase}`;
    composeSeq.current += 1;
    setCompose({
      sessionId: composeSeq.current,
      seed: {
        mode: mode === 'reply' ? 'reply' : 'replyAll',
        to: addressesToInput(toList),
        cc: ccList.length > 0 ? addressesToInput(ccList) : '',
        subject,
        html: buildQuotedHtml(current, mode),
      },
    });
  };

  const handleSent = async (result: SendResponse) => {
    setCompose(null);
    await syncAll();
    if (activeKey === 'sent' || result.messageId) {
      // The Sent folder list should show the new message right away.
      if (activeKey === 'sent') void fetchPage({ page: 1, silent: true, quiet: true });
    }
  };

  const handleComposeClose = async () => {
    setCompose(null);
    await syncAll();
  };

  const handleDraftSaved = (_draftId: number) => {
    void refreshFolders();
    if (activeKey === 'drafts' || activeKey === 'starred') {
      void fetchPage({ page: 1, silent: true, quiet: true });
    }
  };

  // "Send via email" from Drive lands here with ?compose=drive&item=<id>.
  useEffect(() => {
    if (!user) return;
    const composeParam = searchParams.get('compose');
    const itemParam = searchParams.get('item');
    if (composeParam !== 'drive' || !itemParam) return;
    const key = `${composeParam}:${itemParam}`;
    if (driveHandledRef.current === key) return;
    driveHandledRef.current = key;
    setSearchParams({}, { replace: true });

    (async () => {
      try {
        const response = await apiPost<{ attachments: Attachment[] }>('/mail/attachments/from-drive', {
          driveItemIds: [Number(itemParam)],
        });
        composeSeq.current += 1;
        setCompose({
          sessionId: composeSeq.current,
          seed: {
            mode: 'new',
            attachments: response.attachments,
            html: '',
            subject: '',
          },
        });
        toast('File attached from Drive. Add a recipient and send.', { tone: 'success' });
      } catch (err) {
        toast(errorMessage(err), { tone: 'error' });
      }
    })();
  }, [searchParams, setSearchParams, user]);

  // Deep links from global search and Drive: ?folder=, ?open=, ?composeTo=.
  useEffect(() => {
    const folderParam = searchParams.get('folder');
    if (folderParam && folderParam !== activeKey) {
      setActiveKey(folderParam);
      setFilter('all');
      setSearchInput('');
      setDrawerOpen(false);
    }
    // Only react to URL changes — activeKey is read from the current render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const handledOpenRef = useRef<string | null>(null);
  useEffect(() => {
    const openParam = searchParams.get('open');
    if (!openParam) return;
    const key = `open:${openParam}`;
    if (handledOpenRef.current === key) return;
    handledOpenRef.current = key;
    const next = new URLSearchParams(searchParams);
    next.delete('open');
    setSearchParams(next, { replace: true });
    const id = Number(openParam);
    if (!Number.isFinite(id) || id <= 0) return;

    (async () => {
      try {
        const response = await apiGet<MessageResponse>(`/mail/messages/${id}`);
        const found = response.message;
        if (found.folder.role === 'drafts') {
          await openDraft(found.id);
          return;
        }
        setDrawerOpen(false);
        setActiveMessageId(found.id);
        setMessage(found);
        setMessageError(null);
        setMessageLoading(false);
        if (response.wasUnread) {
          setListData((previous) =>
            previous
              ? {
                  ...previous,
                  items: previous.items.map((item) =>
                    item.id === found.id ? { ...item, isRead: true } : item
                  ),
                }
              : previous
          );
          void refreshFolders();
        }
      } catch (err) {
        toast(errorMessage(err), { tone: 'error' });
      }
    })();
  }, [searchParams, setSearchParams, openDraft, refreshFolders, toast]);

  useEffect(() => {
    const composeTo = searchParams.get('composeTo');
    if (!composeTo) return;
    const next = new URLSearchParams(searchParams);
    next.delete('composeTo');
    setSearchParams(next, { replace: true });
    composeSeq.current += 1;
    setDrawerOpen(false);
    setCompose({
      sessionId: composeSeq.current,
      seed: { mode: 'new', to: composeTo },
    });
  }, [searchParams, setSearchParams]);

  // ---------------------------------------------------------------------------
  // List selection & bulk actions
  // ---------------------------------------------------------------------------

  const toggleSelect = (id: number) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const items = listData?.items ?? [];
    setSelectedIds((previous) => {
      const allSelected = items.length > 0 && items.every((item) => previous.has(item.id));
      if (allSelected) return new Set();
      return new Set(items.map((item) => item.id));
    });
  };

  const runBulkDeleteForever = async (ids: number[]) => {
    try {
      const result = await apiPost<{ affected: number }>('/mail/messages/bulk', {
        ids,
        action: 'delete',
      });
      if (activeMessageId != null && ids.includes(activeMessageId)) closeReader();
      setSelectedIds(new Set());
      toast(
        `${result.affected} ${result.affected === 1 ? 'message' : 'messages'} permanently deleted.`,
        { tone: 'success' }
      );
      await syncAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const performBulk = async (action: BulkAction, folderId?: number) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (action === 'delete') {
      setConfirm({ kind: 'delete-forever', ids });
      return;
    }
    const previous = (listData?.items ?? []).filter((item) => selectedIds.has(item.id));
    try {
      const result = await apiPost<{ ok: boolean; affected: number }>('/mail/messages/bulk', {
        ids,
        action,
        folderId,
      });
      setSelectedIds(new Set());
      if (activeMessageId != null && ids.includes(activeMessageId)) closeReader();
      const count = result.affected;
      const many = `${count} ${count === 1 ? 'message' : 'messages'}`;
      const label =
        action === 'read'
          ? 'marked as read'
          : action === 'unread'
            ? 'marked as unread'
            : action === 'star'
              ? 'starred'
              : action === 'unstar'
                ? 'unstarred'
                : action === 'trash'
                  ? 'moved to Trash'
                  : action === 'archive'
                    ? 'archived'
                    : action === 'restore'
                      ? 'moved to Inbox'
                      : `moved to ${folders.find((folder) => folder.id === folderId)?.name ?? 'folder'}`;
      let undo: (() => Promise<unknown>) | null = null;
      if (['move', 'trash', 'archive', 'restore'].includes(action) && previous.length > 0) {
        const groups = new Map<number, number[]>();
        for (const item of previous) {
          const list = groups.get(item.folderId) ?? [];
          list.push(item.id);
          groups.set(item.folderId, list);
        }
        undo = () =>
          Promise.all(
            [...groups.entries()].map(([targetFolderId, groupIds]) =>
              apiPost('/mail/messages/bulk', { ids: groupIds, action: 'move', folderId: targetFolderId })
            )
          );
      } else if (action === 'read' || action === 'unread') {
        const revertIds = previous
          .filter((item) => (action === 'read' ? !item.isRead : item.isRead))
          .map((item) => item.id);
        if (revertIds.length > 0) {
          undo = () =>
            apiPost('/mail/messages/bulk', {
              ids: revertIds,
              action: action === 'read' ? 'unread' : 'read',
            });
        }
      } else if (action === 'star' || action === 'unstar') {
        const revertIds = previous
          .filter((item) => (action === 'star' ? !item.isStarred : item.isStarred))
          .map((item) => item.id);
        if (revertIds.length > 0) {
          undo = () =>
            apiPost('/mail/messages/bulk', {
              ids: revertIds,
              action: action === 'star' ? 'unstar' : 'star',
            });
        }
      }
      toast(`${many} ${label}.`, {
        tone: 'success',
        ...(undo
          ? {
              action: {
                label: 'Undo',
                onClick: () => {
                  void (async () => {
                    try {
                      await (undo as () => Promise<unknown>)();
                      toast('Action undone.', { tone: 'info' });
                      await syncAll();
                    } catch (err) {
                      toast(errorMessage(err), { tone: 'error' });
                    }
                  })();
                },
              },
            }
          : {}),
      });
      await syncAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  // ---------------------------------------------------------------------------
  // Folder management
  // ---------------------------------------------------------------------------

  const selectFolder = (key: string) => {
    setActiveKey(key);
    setFilter('all');
    setSearchInput('');
    setDrawerOpen(false);
    const next = new URLSearchParams(searchParams);
    if (key === 'inbox') next.delete('folder');
    else next.set('folder', key);
    next.delete('open');
    setSearchParams(next, { replace: true });
  };

  const createFolder = async (event: FormEvent) => {
    event.preventDefault();
    const name = newFolderName.trim();
    if (!name) {
      setNewFolderError('Give your folder a name.');
      return;
    }
    if (newFolderBusy) return;
    setNewFolderBusy(true);
    setNewFolderError(null);
    try {
      const created = await apiPost<MailFolder>('/mail/folders', { name });
      await refreshFolders();
      setNewFolderOpen(false);
      setNewFolderName('');
      toast(`Folder “${created.name}” created.`, { tone: 'success' });
    } catch (err) {
      setNewFolderError(errorMessage(err));
    } finally {
      setNewFolderBusy(false);
    }
  };

  const handleLabelsChanged = async () => {
    const next = await refreshLabels();
    if (next && activeKey.startsWith('label:')) {
      const currentId = Number(activeKey.slice(6));
      if (!next.some((label) => label.id === currentId)) {
        setActiveKey('inbox');
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('folder');
        nextParams.delete('open');
        setSearchParams(nextParams, { replace: true });
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Confirm dialog handling
  // ---------------------------------------------------------------------------

  const confirmConfig = (() => {
    if (!confirm) return null;
    if (confirm.kind === 'empty-trash') {
      return {
        title: 'Empty Trash?',
        message: 'All messages in Trash will be permanently deleted. This cannot be undone.',
        confirmLabel: 'Empty Trash',
        tone: 'danger' as const,
      };
    }
    if (confirm.kind === 'delete-folder') {
      return {
        title: `Delete “${confirm.folder.name}”?`,
        message: 'The folder will be removed and its messages will be moved back to Inbox. Nothing is deleted.',
        confirmLabel: 'Delete folder',
        tone: 'danger' as const,
      };
    }
    const count = confirm.ids.length;
    return {
      title: count === 1 ? 'Delete this message forever?' : `Delete ${count} messages forever?`,
      message: "This can't be undone. The message and its attachments will be permanently removed.",
      confirmLabel: count === 1 ? 'Delete forever' : `Delete ${count} forever`,
      tone: 'danger' as const,
    };
  })();

  const handleConfirm = async () => {
    if (!confirm || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'empty-trash') {
        const result = await apiPost<{ removed: number }>('/mail/trash/empty', {});
        if (activeMessageId != null) closeReader();
        setSelectedIds(new Set());
        toast(
          result.removed > 0
            ? `Trash emptied — ${result.removed} ${result.removed === 1 ? 'message' : 'messages'} removed.`
            : 'Trash is already empty.',
          { tone: 'success' }
        );
        await syncAll();
      } else if (confirm.kind === 'delete-folder') {
        const target = confirm.folder;
        await apiDelete(`/mail/folders/${target.id}`);
        if (activeKey === target.key) setActiveKey('inbox');
        await refreshFolders();
        if (activeKey !== target.key) await fetchPage({ page: 1, silent: true, quiet: true });
        toast(`Folder “${target.name}” deleted. Messages moved to Inbox.`, { tone: 'success' });
      } else {
        await runBulkDeleteForever(confirm.ids);
      }
      setConfirm(null);
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setConfirmBusy(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts
  // ---------------------------------------------------------------------------

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (event.key === 'Escape' && drawerOpen) {
      event.preventDefault();
      setDrawerOpen(false);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'c') {
      event.preventDefault();
      openNewCompose();
      return;
    }
    if (!message || messageLoading) return;
    if (key === 'r') {
      event.preventDefault();
      void handleReply('reply');
    } else if (key === 'a') {
      event.preventDefault();
      void handleReply('replyAll');
    } else if (key === 'f') {
      event.preventDefault();
      void handleReply('forward');
    } else if (key === 'e') {
      if (message.folder.role !== 'archive' && message.folder.role !== 'trash') {
        event.preventDefault();
        void moveMessage('archive');
      }
    } else if (key === 'escape') {
      closeReader();
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (!user) return null;

  return (
    <div className="mail-workspace">
      <FolderSidebar
        folders={folders}
        labels={labels}
        starredCount={foldersData?.starredCount ?? 0}
        activeKey={activeKey}
        onSelect={selectFolder}
        onCompose={openNewCompose}
        onNewFolder={() => {
          setNewFolderName('');
          setNewFolderError(null);
          setNewFolderOpen(true);
        }}
        onDeleteFolder={(folder) => setConfirm({ kind: 'delete-folder', folder })}
        onOpenLabels={() => setLabelsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAccounts={() => setAccountsOpen(true)}
        onOpenContacts={() => setContactsOpen(true)}
        storage={storage}
        user={user}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        mailMode={mailMode}
      />

      {drawerOpen && <div className="sidebar-scrim" onMouseDown={() => setDrawerOpen(false)} />}

      <MessageList
        folderKey={activeKey}
        folderTitle={folderTitle}
        items={listData?.items ?? []}
        total={listData?.total ?? 0}
        hasMore={Boolean(listData?.hasMore)}
        loading={listLoading}
        loadingMore={loadingMore}
        onLoadMore={() => {
          if (!loadingMore && listData?.hasMore) {
            void fetchPage({ page: (listData.page ?? 1) + 1, append: true });
          }
        }}
        refreshing={refreshing}
        error={listError}
        filter={filter}
        onFilterChange={setFilter}
        search={searchInput}
        onSearchChange={setSearchInput}
        onOpenMenu={() => setDrawerOpen(true)}
        selectedIds={selectedIds}
        onToggleSelect={toggleSelect}
        onToggleSelectAll={toggleSelectAll}
        activeId={activeMessageId}
        onOpen={(summary) => void openMessage(summary)}
        onStar={(summary) => void starMessage(summary)}
        onBulk={(action, folderId) => void performBulk(action, folderId)}
        onCancelScheduled={(summary) => void cancelScheduled(summary)}
        onEmptyTrash={() => setConfirm({ kind: 'empty-trash' })}
        onRetry={() => void fetchPage({ page: 1 })}
        onCompose={openNewCompose}
        folders={folders}
        currentFolderId={activeFolder?.id ?? null}
        user={user}
      />

      <MessageReader
        message={message}
        loading={messageLoading}
        error={messageError}
        folders={folders}
        labels={labels}
        savingAttachmentId={savingAttachmentId}
        onRetry={retryOpenMessage}
        onClose={closeReader}
        onStar={starCurrentMessage}
        onReply={() => void handleReply('reply')}
        onReplyAll={() => void handleReply('replyAll')}
        onForward={() => void handleReply('forward')}
        onArchive={() => void moveMessage('archive')}
        onTrash={() => void moveMessage('trash')}
        onRestore={() => void moveMessage('restore')}
        onDeleteForever={() => {
          if (message) setConfirm({ kind: 'delete-forever', ids: [message.id] });
        }}
        onMarkUnread={() => void markCurrentUnread()}
        onMove={(folderId) => void moveMessage('move', folderId)}
        onToggleLabel={(labelId, add) => void toggleMessageLabel(labelId, add)}
        onSaveToDrive={(attachment) => void saveAttachmentToDrive(attachment)}
      />

      <button
        type="button"
        className="compose-fab mobile-only"
        onClick={openNewCompose}
        aria-label="Compose new message"
        title="Compose"
      >
        <FilePenLine size={23} />
      </button>

      {compose && (
        <ComposeModal
          key={compose.sessionId}
          seed={compose.seed}
          user={user}
          mailMode={mailMode}
          onClose={() => void handleComposeClose()}
          onSent={(result) => void handleSent(result)}
          onDraftSaved={handleDraftSaved}
        />
      )}

      <Modal
        open={newFolderOpen}
        onClose={() => {
          if (!newFolderBusy) setNewFolderOpen(false);
        }}
        size="sm"
        dismissible={!newFolderBusy}
        labelledBy="new-folder-title"
      >
        <form className="dialog-form" onSubmit={createFolder}>
          <div className="dialog-head">
            <span className="dialog-icon">
              <FolderPlus size={19} />
            </span>
            <div>
              <h2 id="new-folder-title">New folder</h2>
              <p>Give it a short, clear name. You can move messages into it any time.</p>
            </div>
          </div>
          <label className="field">
            <span className="field-label">Folder name</span>
            <span className="field-control">
              <input
                type="text"
                value={newFolderName}
                onChange={(event) => {
                  setNewFolderName(event.target.value);
                  setNewFolderError(null);
                }}
                placeholder="e.g. Projects, Receipts, Travel"
                maxLength={32}
                disabled={newFolderBusy}
                data-autofocus
              />
            </span>
          </label>
          {newFolderError && (
            <div className="form-error" role="alert">
              {newFolderError}
            </div>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setNewFolderOpen(false)}
              disabled={newFolderBusy}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={newFolderBusy}>
              {newFolderBusy && <Spinner size={14} />}
              Create folder
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmConfig != null}
        title={confirmConfig?.title ?? ''}
        message={confirmConfig?.message}
        confirmLabel={confirmConfig?.confirmLabel}
        tone={confirmConfig?.tone}
        busy={confirmBusy}
        onConfirm={() => void handleConfirm()}
        onCancel={() => {
          if (!confirmBusy) setConfirm(null);
        }}
      />

      <MailSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onImport={() => {
          setSettingsOpen(false);
          setAccountsOpen(true);
        }}
      />
      <MailAccountsModal open={accountsOpen} onClose={() => setAccountsOpen(false)} />
      <ContactsModal open={contactsOpen} onClose={() => setContactsOpen(false)} />
      <LabelsModal
        open={labelsOpen}
        onClose={() => setLabelsOpen(false)}
        onChanged={() => void handleLabelsChanged()}
      />
    </div>
  );
}
