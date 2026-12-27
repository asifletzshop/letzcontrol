import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Bold,
  CalendarClock,
  Clock,
  Cloud,
  Eraser,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Save,
  Send,
  Strikethrough,
  Trash2,
  Underline,
  Upload,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { FileGlyph } from '../FileIcon';
import { Spinner } from '../Feedback';
import { DrivePickerModal } from './DrivePickerModal';
import { useToast } from '../Toast';
import { useAuth } from '../../context/AuthContext';
import { ApiError, api, apiDelete, apiGet, apiPost } from '../../lib/api';
import type {
  Attachment,
  ContactSuggestion,
  MailMode,
  MessageFull,
  SendResponse,
  User,
} from '../../lib/types';
import type { ComposeSeed } from './types';
import {
  cx,
  escapeHtml,
  firstInvalidRecipient,
  formatBytes,
  hasAnyRecipient,
  sanitizeRichHtml,
} from '../../lib/utils';

interface ComposeModalProps {
  seed: ComposeSeed;
  user: User;
  mailMode: MailMode;
  onClose: () => void;
  onSent: (result: SendResponse) => void;
  onDraftSaved: (draftId: number) => void;
}

interface Snapshot {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  ids: number[];
}

interface UploadingFile {
  key: number;
  name: string;
  size: number;
}

const TITLES: Record<ComposeSeed['mode'], string> = {
  new: 'New message',
  reply: 'Reply',
  replyAll: 'Reply all',
  forward: 'Forward',
  draft: 'Edit draft',
};

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function tokenStartIndex(value: string): number {
  return value.lastIndexOf(',') + 1;
}

function RecipientInput({
  id,
  value,
  onChange,
  onErrorClear,
  placeholder,
  disabled,
  autoFocus,
  ariaLabel,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  onErrorClear?: () => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  ariaLabel?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const token = value.slice(tokenStartIndex(value)).trim();

  useEffect(() => {
    if (!open || disabled) return;
    if (!token) {
      setSuggestions([]);
      setLoading(false);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      apiGet<{ suggestions: ContactSuggestion[] }>(
        `/mail/contacts/suggest?q=${encodeURIComponent(token)}`
      )
        .then((data) => {
          if (!alive) return;
          setSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
          setActiveIndex(0);
        })
        .catch(() => {
          if (alive) setSuggestions([]);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, 160);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, token, disabled]);

  const applySuggestion = (suggestion: ContactSuggestion) => {
    const start = tokenStartIndex(value);
    const prefix = value.slice(0, start);
    const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
    const name = (suggestion.name || '').trim();
    const label =
      name && name.toLowerCase() !== suggestion.email.toLowerCase()
        ? `${name} <${suggestion.email}>`
        : suggestion.email;
    onChange(`${prefix}${needsSpace ? ' ' : ''}${label}, `);
    onErrorClear?.();
    setOpen(false);
    setSuggestions([]);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (event.key === 'Escape') setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (suggestions.length ? (index + 1) % suggestions.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) =>
        suggestions.length ? (index - 1 + suggestions.length) % suggestions.length : 0
      );
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (suggestions.length > 0) {
        event.preventDefault();
        applySuggestion(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
    }
  };

  const showList = open && !disabled && token.length > 0 && (loading || suggestions.length > 0);

  return (
    <div className="recipient-input-wrap">
      <input
        ref={inputRef}
        id={id}
        className="compose-input"
        type="text"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          onErrorClear?.();
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 130);
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={showList}
        role="combobox"
      />
      {showList && (
        <ul className="contact-suggest" role="listbox" aria-label="Contact suggestions">
          {loading && suggestions.length === 0 ? (
            <li className="contact-suggest-loading">
              <Spinner size={14} />
              <span>Searching contacts…</span>
            </li>
          ) : (
            suggestions.map((suggestion, index) => (
              <li key={`${suggestion.email}-${index}`} role="option" aria-selected={index === activeIndex}>
                <button
                  type="button"
                  className={cx('contact-suggest-row', index === activeIndex && 'is-active')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => applySuggestion(suggestion)}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <span className="contact-suggest-avatar" aria-hidden="true">
                    {(suggestion.name || suggestion.email).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="contact-suggest-text">
                    <strong>{suggestion.name || suggestion.email}</strong>
                    <small>{suggestion.email}</small>
                  </span>
                  {suggestion.recent && <span className="contact-suggest-tag">Recent</span>}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

export function ComposeModal({ seed, user, mailMode, onClose, onSent, onDraftSaved }: ComposeModalProps) {
  const { toast } = useToast();
  const { settings } = useAuth();
  const initialHtmlRef = useRef((() => {
    const base = seed.html ?? '';
    const signature = (settings.signatureHtml || '').trim();
    if (seed.mode === 'draft' || !signature) return base;
    return `${base}<p><br></p>${sanitizeRichHtml(signature)}`;
  })());

  const [to, setTo] = useState(seed.to ?? '');
  const [cc, setCc] = useState(seed.cc ?? '');
  const [bcc, setBcc] = useState(seed.bcc ?? '');
  const [showCc, setShowCc] = useState(Boolean(seed.cc));
  const [showBcc, setShowBcc] = useState(Boolean(seed.bcc));
  const [subject, setSubject] = useState(seed.subject ?? '');
  const [attachments, setAttachments] = useState<Attachment[]>(seed.attachments ?? []);
  const [uploading, setUploading] = useState<UploadingFile[]>([]);
  const [draftId, setDraftId] = useState<number | null>(seed.draftId ?? null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState<'save' | 'discard' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState('');

  const persistedIdsRef = useRef<Set<number>>(new Set(seed.draftId ? (seed.attachments ?? []).map((a) => a.id) : []));
  const baselineRef = useRef<Snapshot | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadSeq = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const editor = editorRef.current;
    if (editor) editor.innerHTML = initialHtmlRef.current;
    baselineRef.current = {
      to: seed.to ?? '',
      cc: seed.cc ?? '',
      bcc: seed.bcc ?? '',
      subject: seed.subject ?? '',
      html: initialHtmlRef.current,
      ids: (seed.attachments ?? []).map((a) => a.id),
    };
    return () => {
      aliveRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = sending || savingDraft || uploading.length > 0;
  const locked = sending || savingDraft || confirmBusy !== null;

  const attachedDriveIds = useMemo(() => {
    const set = new Set<number>();
    for (const attachment of attachments) {
      if (typeof attachment.driveItemId === 'number') set.add(attachment.driveItemId);
    }
    return set;
  }, [attachments]);

  const effectiveCc = showCc ? cc : '';
  const effectiveBcc = showBcc ? bcc : '';

  const externalCount = useMemo(() => {
    const text = [to, effectiveCc, effectiveBcc].join(',');
    const matches = text.match(/[^\s@<>()",;:]+@[^\s@<>()",;:]+/g) ?? [];
    return matches.filter((address) => !address.toLowerCase().endsWith('@letzmail.dev')).length;
  }, [to, effectiveCc, effectiveBcc]);

  const readEditorHtml = () => editorRef.current?.innerHTML ?? '';

  const snapshot = (): Snapshot => ({
    to,
    cc: effectiveCc,
    bcc: effectiveBcc,
    subject,
    html: readEditorHtml(),
    ids: attachments.map((a) => a.id),
  });

  const isDirty = () => {
    const baseline = baselineRef.current;
    if (!baseline) return true;
    return JSON.stringify(snapshot()) !== JSON.stringify(baseline);
  };

  const cleanupPendingAttachments = async () => {
    const pending = attachments.filter((a) => !persistedIdsRef.current.has(a.id));
    await Promise.allSettled(pending.map((a) => apiDelete(`/mail/attachments/${a.id}`)));
  };

  // ---------------------------------------------------------------------------
  // Attachments
  // ---------------------------------------------------------------------------

  const uploadFiles = async (files: File[]) => {
    for (const file of files) {
      const key = ++uploadSeq.current;
      setUploading((list) => [...list, { key, name: file.name, size: file.size }]);
      const form = new FormData();
      form.append('file', file, file.name);
      try {
        const result = await api<{ attachment: Attachment }>('/mail/attachments', {
          method: 'POST',
          body: form,
        });
        if (!aliveRef.current) return;
        setAttachments((list) => [...list, result.attachment]);
      } catch (err) {
        toast(`Couldn't attach ${file.name}: ${errorMessage(err)}`, { tone: 'error' });
      } finally {
        if (aliveRef.current) {
          setUploading((list) => list.filter((item) => item.key !== key));
        }
      }
    }
  };

  const handleFilesPicked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void uploadFiles(files);
  };

  const removeAttachment = (attachment: Attachment) => {
    setAttachments((list) => list.filter((item) => item.id !== attachment.id));
    persistedIdsRef.current.delete(attachment.id);
    apiDelete(`/mail/attachments/${attachment.id}`).catch(() => {
      /* the server may already have removed it with a draft purge */
    });
  };

  const attachFromDrive = async (itemIds: number[]) => {
    try {
      const result = await apiPost<{ attachments: Attachment[] }>('/mail/attachments/from-drive', {
        driveItemIds: itemIds,
      });
      setAttachments((list) => [...list, ...result.attachments]);
      toast(
        `${result.attachments.length} ${result.attachments.length === 1 ? 'file' : 'files'} attached from Drive.`,
        { tone: 'success' }
      );
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
      throw err;
    }
  };

  // ---------------------------------------------------------------------------
  // Drafts & sending
  // ---------------------------------------------------------------------------

  const saveDraft = async (options: { announce?: boolean } = {}): Promise<boolean> => {
    if (savingDraft || sending) return false;
    setSavingDraft(true);
    setError(null);
    const html = readEditorHtml();
    try {
      const result = await apiPost<{ message: MessageFull }>('/mail/drafts', {
        id: draftId ?? undefined,
        to,
        cc: effectiveCc,
        bcc: effectiveBcc,
        subject,
        html,
        attachments: attachments.map((a) => a.id),
      });
      if (!aliveRef.current) return false;
      const message = result.message;
      setDraftId(message.id);
      const serverAttachments = message.attachments;
      setAttachments((list) => {
        // Keep any local attachment objects that the server also returned so
        // that "from Drive" metadata (driveItemId) survives a draft save.
        const byId = new Map(serverAttachments.map((item) => [item.id, item]));
        const merged = list
          .filter((item) => byId.has(item.id))
          .map((item) => ({ ...item, ...byId.get(item.id)! }));
        return merged;
      });
      persistedIdsRef.current = new Set(serverAttachments.map((item) => item.id));
      baselineRef.current = {
        to,
        cc: effectiveCc,
        bcc: effectiveBcc,
        subject,
        html,
        ids: serverAttachments.map((item) => item.id),
      };
      onDraftSaved(message.id);
      if (options.announce !== false) toast('Draft saved.', { tone: 'success' });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      if (options.announce !== false) toast(errorMessage(err), { tone: 'error' });
      return false;
    } finally {
      if (aliveRef.current) setSavingDraft(false);
    }
  };

  const validateRecipients = (): boolean => {
    if (!hasAnyRecipient(to, effectiveCc, effectiveBcc)) {
      setError('Add at least one recipient before sending.');
      return false;
    }
    const invalid = firstInvalidRecipient(to, effectiveCc, effectiveBcc);
    if (invalid) {
      setError(`Check this email address: ${invalid}`);
      return false;
    }
    return true;
  };

  const handleSend = async () => {
    if (locked || uploading.length > 0) return;
    setError(null);
    if (!validateRecipients()) return;

    setSending(true);
    try {
      const result = await apiPost<SendResponse>('/mail/send', {
        to,
        cc: effectiveCc,
        bcc: effectiveBcc,
        subject,
        html: readEditorHtml(),
        attachments: attachments.map((a) => a.id),
        draftId: draftId ?? undefined,
        undoSeconds: settings.undoSeconds ?? 0,
      });
      if (result.scheduled) {
        const seconds = result.undoSeconds ?? 0;
        if (seconds > 0) {
          const scheduledId = result.messageId;
          toast(`Sending in ${seconds}s — you can still take it back.`, {
            tone: 'info',
            duration: Math.max(5000, seconds * 1000 + 1500),
            action: {
              label: 'Undo',
              onClick: () => {
                void (async () => {
                  try {
                    await apiDelete(`/mail/scheduled/${scheduledId}`);
                    toast('Send cancelled — the message is saved in Drafts.', { tone: 'info' });
                    onSent({ ...result, scheduled: false });
                  } catch (err) {
                    toast(errorMessage(err), { tone: 'error' });
                  }
                })();
              },
            },
          });
        } else {
          toast('Message sent.', { tone: 'success' });
        }
        onSent(result);
        return;
      }
      if (result.warning) {
        toast(result.warning, { tone: 'warning', duration: 8000 });
      } else if (result.deliveredLocal > 0) {
        toast(
          `Delivered to ${result.deliveredLocal} LetzMail ${result.deliveredLocal === 1 ? 'inbox' : 'inboxes'}.`,
          { tone: 'success' }
        );
      } else {
        toast('Message sent.', { tone: 'success' });
      }
      onSent(result);
    } catch (err) {
      if (aliveRef.current) {
        setError(errorMessage(err));
        setSending(false);
      }
    }
  };

  const handleScheduleSend = async () => {
    if (locked || uploading.length > 0) return;
    setError(null);
    if (!validateRecipients()) return;
    const when = new Date(scheduleAt);
    if (!scheduleAt || Number.isNaN(when.getTime())) {
      setError('Choose a date and time to schedule this send.');
      return;
    }
    if (when.getTime() <= Date.now() + 500) {
      setError('Pick a time in the future to schedule this send.');
      return;
    }
    setSending(true);
    try {
      const result = await apiPost<SendResponse>('/mail/send', {
        to,
        cc: effectiveCc,
        bcc: effectiveBcc,
        subject,
        html: readEditorHtml(),
        attachments: attachments.map((a) => a.id),
        draftId: draftId ?? undefined,
        scheduledAt: when.toISOString(),
      });
      toast(
        `Scheduled for ${when.toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })}. Cancel it any time from Drafts.`,
        { tone: 'success' }
      );
      setScheduleOpen(false);
      onSent(result);
    } catch (err) {
      if (aliveRef.current) {
        setError(errorMessage(err));
        setSending(false);
      }
    }
  };

  const handleComposeDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    if (locked) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  };

  const handleComposeDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (locked) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragging) setDragging(true);
  };

  const handleComposeDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDragging(false);
  };

  const handleComposeDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (locked) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) void uploadFiles(files);
  };

  const discardAndClose = async () => {
    setConfirmBusy('discard');
    try {
      const ids = attachments.map((a) => a.id);
      await Promise.allSettled([
        ...ids.map((id) => apiDelete(`/mail/attachments/${id}`)),
        ...(draftId != null
          ? [
              (async () => {
                await apiPost('/mail/messages/bulk', { ids: [draftId], action: 'trash' });
                await apiPost('/mail/messages/bulk', { ids: [draftId], action: 'delete' });
              })(),
            ]
          : []),
      ]);
    } catch {
      /* best effort */
    }
    if (draftId != null) toast('Draft discarded.', { tone: 'info' });
    onClose();
  };

  const requestClose = async () => {
    if (sending || savingDraft) return;
    if (!isDirty()) {
      await cleanupPendingAttachments();
      onClose();
      return;
    }
    setConfirmOpen(true);
  };

  const handleConfirmSave = async () => {
    setConfirmBusy('save');
    const ok = await saveDraft({ announce: false });
    setConfirmBusy(null);
    if (ok) {
      setConfirmOpen(false);
      toast('Draft saved.', { tone: 'success' });
      onClose();
    } else {
      setConfirmOpen(false);
    }
  };

  const handleEditorPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const html = event.clipboardData.getData('text/html');
    const text = event.clipboardData.getData('text/plain');
    if (!html && !text) return;
    event.preventDefault();
    if (html) {
      document.execCommand('insertHTML', false, sanitizeRichHtml(html));
    } else {
      document.execCommand('insertText', false, text);
    }
  };

  const applyCommand = (command: string, value?: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    document.execCommand(command, false, value);
  };

  const insertLink = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection();
    let savedRange: Range | null = null;
    if (selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)) {
      savedRange = selection.getRangeAt(0).cloneRange();
    }
    const raw = window.prompt('Link URL', 'https://');
    if (!raw) return;
    let url = raw.trim();
    if (!url) return;
    if (!/^(https?:|mailto:)/i.test(url)) url = `https://${url}`;
    if (savedRange && selection) {
      selection.removeAllRanges();
      selection.addRange(savedRange);
    }
    if (!savedRange || savedRange.collapsed) {
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`
      );
    } else {
      document.execCommand('createLink', false, url);
    }
  };

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSend();
    }
  };

  const recipientPlaceholder = 'name@example.com, another@example.com';

  return (
    <>
      <Modal
        open
        onClose={() => void requestClose()}
        size="xl"
        className="compose-panel"
        labelledBy="compose-title"
        dismissible={!locked}
      >
        <div
          className={cx('compose', dragging && 'is-dragging')}
          onKeyDown={handleRootKeyDown}
          onDragEnter={handleComposeDragEnter}
          onDragOver={handleComposeDragOver}
          onDragLeave={handleComposeDragLeave}
          onDrop={handleComposeDrop}
        >
          <header className="compose-head">
            <div className="compose-head-title">
              <h2 id="compose-title">{TITLES[seed.mode]}</h2>
              {draftId != null && <span className="tag tag-neutral">Draft</span>}
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void requestClose()}
              disabled={sending || savingDraft}
              aria-label="Close composer"
              title="Close (Esc)"
            >
              <X size={19} />
            </button>
          </header>

          <div className="compose-fields">
            <div className="compose-from">
              <span className="compose-label">From</span>
              <span className="compose-from-value">
                {user.name} <span>&lt;{user.email}&gt;</span>
              </span>
            </div>

            <div className="compose-row">
              <label className="compose-label" htmlFor="compose-to">
                To
              </label>
              <RecipientInput
                id="compose-to"
                value={to}
                onChange={setTo}
                onErrorClear={() => setError(null)}
                placeholder={recipientPlaceholder}
                disabled={sending}
                autoFocus
                ariaLabel="To"
              />
              <div className="compose-toggles">
                {!showCc && (
                  <button type="button" className="link-btn" onClick={() => setShowCc(true)}>
                    Cc
                  </button>
                )}
                {!showBcc && (
                  <button type="button" className="link-btn" onClick={() => setShowBcc(true)}>
                    Bcc
                  </button>
                )}
              </div>
            </div>

            {showCc && (
              <div className="compose-row">
                <label className="compose-label" htmlFor="compose-cc">
                  Cc
                </label>
                <RecipientInput
                  id="compose-cc"
                  value={cc}
                  onChange={setCc}
                  onErrorClear={() => setError(null)}
                  placeholder={recipientPlaceholder}
                  disabled={sending}
                  ariaLabel="Cc"
                />
              </div>
            )}

            {showBcc && (
              <div className="compose-row">
                <label className="compose-label" htmlFor="compose-bcc">
                  Bcc
                </label>
                <RecipientInput
                  id="compose-bcc"
                  value={bcc}
                  onChange={setBcc}
                  onErrorClear={() => setError(null)}
                  placeholder={recipientPlaceholder}
                  disabled={sending}
                  ariaLabel="Bcc"
                />
              </div>
            )}

            <div className="compose-row compose-row-subject">
              <input
                className="compose-input compose-subject"
                type="text"
                value={subject}
                onChange={(event) => {
                  setSubject(event.target.value);
                  setError(null);
                }}
                placeholder="Subject"
                aria-label="Subject"
                maxLength={400}
                disabled={sending}
              />
            </div>

            {mailMode === 'demo' && externalCount > 0 && (
              <p className="compose-note">
                Demo mode: external addresses won&apos;t actually receive this email. It will be saved to
                Sent, and <strong>@letzmail.dev</strong> recipients get it instantly.
              </p>
            )}

            {error && (
              <div className="compose-error" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="editor-toolbar" role="toolbar" aria-label="Formatting">
            <button
              type="button"
              className="editor-tool"
              title="Bold (Ctrl+B)"
              aria-label="Bold"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('bold')}
            >
              <Bold size={16} />
            </button>
            <button
              type="button"
              className="editor-tool"
              title="Italic (Ctrl+I)"
              aria-label="Italic"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('italic')}
            >
              <Italic size={16} />
            </button>
            <button
              type="button"
              className="editor-tool"
              title="Underline (Ctrl+U)"
              aria-label="Underline"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('underline')}
            >
              <Underline size={16} />
            </button>
            <button
              type="button"
              className="editor-tool"
              title="Strikethrough"
              aria-label="Strikethrough"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('strikeThrough')}
            >
              <Strikethrough size={16} />
            </button>
            <span className="editor-tool-sep" />
            <button
              type="button"
              className="editor-tool"
              title="Bulleted list"
              aria-label="Bulleted list"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('insertUnorderedList')}
            >
              <List size={16} />
            </button>
            <button
              type="button"
              className="editor-tool"
              title="Numbered list"
              aria-label="Numbered list"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCommand('insertOrderedList')}
            >
              <ListOrdered size={16} />
            </button>
            <span className="editor-tool-sep" />
            <button
              type="button"
              className="editor-tool"
              title="Insert link"
              aria-label="Insert link"
              onMouseDown={(event) => event.preventDefault()}
              onClick={insertLink}
            >
              <Link2 size={16} />
            </button>
            <button
              type="button"
              className="editor-tool"
              title="Clear formatting"
              aria-label="Clear formatting"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                applyCommand('removeFormat');
                applyCommand('unlink');
              }}
            >
              <Eraser size={16} />
            </button>
          </div>

          <div
            ref={editorRef}
            className="compose-editor"
            contentEditable={!sending}
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="Message body"
            data-placeholder="Write your message…"
            onPaste={handleEditorPaste}
          />

          {(attachments.length > 0 || uploading.length > 0) && (
            <div className="compose-attachments" aria-label="Attachments">
              {attachments.map((attachment) => (
                <span key={attachment.id} className="attach-chip">
                  <FileGlyph name={attachment.name} mime={attachment.mime} size="sm" />
                  <span className="attach-chip-text">
                    <span className="attach-chip-name" title={attachment.name}>
                      {attachment.name}
                    </span>
                    <span className="attach-chip-meta">
                      {formatBytes(attachment.size)}
                      {attachment.source === 'drive' ? ' · Drive' : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="attach-chip-remove"
                    onClick={() => removeAttachment(attachment)}
                    aria-label={`Remove ${attachment.name}`}
                    title="Remove attachment"
                    disabled={sending}
                  >
                    <X size={13} />
                  </button>
                </span>
              ))}
              {uploading.map((item) => (
                <span key={`up-${item.key}`} className="attach-chip is-uploading">
                  <Spinner size={14} />
                  <span className="attach-chip-text">
                    <span className="attach-chip-name">{item.name}</span>
                    <span className="attach-chip-meta">Uploading… {formatBytes(item.size)}</span>
                  </span>
                </span>
              ))}
            </div>
          )}

          {scheduleOpen && (
            <div className="schedule-panel" aria-label="Send later">
              <span className="schedule-panel-icon">
                <CalendarClock size={18} />
              </span>
              <div className="schedule-panel-text">
                <strong>Send later</strong>
                <span>Pick a date and time. It stays in Drafts until then and can be cancelled.</span>
              </div>
              <input
                type="datetime-local"
                className="schedule-input"
                value={scheduleAt}
                min={toLocalInputValue(new Date(Date.now() + 60_000))}
                onChange={(event) => {
                  setScheduleAt(event.target.value);
                  setError(null);
                }}
                disabled={sending}
                aria-label="Schedule send date and time"
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setScheduleOpen(false)}
                disabled={sending}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleScheduleSend()}
                disabled={locked || uploading.length > 0 || !scheduleAt}
              >
                {sending ? <Spinner size={14} /> : <CalendarClock size={15} />}
                Schedule send
              </button>
            </div>
          )}

          <footer className="compose-foot">
            <div className="compose-foot-left">
              <button
                type="button"
                className="btn btn-primary compose-send"
                onClick={() => void handleSend()}
                disabled={locked || uploading.length > 0}
              >
                {sending ? <Spinner size={16} /> : <Send size={16} />}
                {sending ? 'Sending…' : 'Send'}
              </button>
              <span className="compose-send-hint">Ctrl + Enter</span>
              <button
                type="button"
                className={cx('icon-text-btn send-later-btn', scheduleOpen && 'is-active')}
                onClick={() => {
                  setScheduleOpen((open) => {
                    const next = !open;
                    if (next && !scheduleAt) {
                      const rounded = new Date(Date.now() + 5 * 60_000);
                      rounded.setSeconds(0, 0);
                      setScheduleAt(toLocalInputValue(rounded));
                    }
                    return next;
                  });
                  setError(null);
                }}
                disabled={sending}
                title="Send later"
                aria-expanded={scheduleOpen}
              >
                <Clock size={16} />
                <span className="btn-label">Send later</span>
              </button>
            </div>
            <div className="compose-foot-right">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={handleFilesPicked}
                aria-hidden="true"
                tabIndex={-1}
              />
              <button
                type="button"
                className="icon-text-btn"
                onClick={() => fileInputRef.current?.click()}
                disabled={sending}
                title="Attach files"
              >
                <Paperclip size={17} />
                <span className="btn-label">Attach</span>
              </button>
              {user.driveAllowed !== false && (
                <button
                  type="button"
                  className="icon-text-btn"
                  onClick={() => setPickerOpen(true)}
                  disabled={sending}
                  title="Attach from LetzMail Drive"
                >
                  <Cloud size={17} />
                  <span className="btn-label">From Drive</span>
                </button>
              )}
              <button
                type="button"
                className="icon-text-btn"
                onClick={() => void saveDraft()}
                disabled={locked}
                title="Save draft"
              >
                {savingDraft ? <Spinner size={15} /> : <Save size={17} />}
                <span className="btn-label">{savingDraft ? 'Saving…' : 'Save draft'}</span>
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-danger"
                onClick={() => void requestClose()}
                disabled={sending || savingDraft}
                title="Discard message"
                aria-label="Discard message"
              >
                <Trash2 size={17} />
              </button>
            </div>
          </footer>
          {dragging && (
            <div className="compose-drop-overlay" aria-hidden="true">
              <span className="compose-drop-icon">
                <Upload size={26} />
              </span>
              <strong>Drop files to attach</strong>
              <span>They'll be uploaded and added to this message.</span>
            </div>
          )}
        </div>
      </Modal>

      <DrivePickerModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        attachedDriveIds={attachedDriveIds}
        onAttach={attachFromDrive}
      />

      <Modal
        open={confirmOpen}
        onClose={() => {
          if (!confirmBusy) setConfirmOpen(false);
        }}
        size="sm"
        dismissible={!confirmBusy}
        labelledBy="compose-confirm-title"
      >
        <div className="confirm-draft">
          <h2 id="compose-confirm-title">Save this message?</h2>
          <p>
            {draftId != null
              ? 'You have unsaved changes to this draft. Save them before closing, or discard the draft entirely.'
              : "You've started a message. Would you like to save it as a draft before closing?"}
          </p>
          <div className="confirm-draft-actions">
            <button
              type="button"
              className="btn btn-ghost btn-danger-text"
              onClick={() => void discardAndClose()}
              disabled={confirmBusy !== null}
            >
              {confirmBusy === 'discard' ? <Spinner size={14} /> : <Trash2 size={15} />}
              {draftId != null ? 'Discard draft' : 'Discard'}
            </button>
            <span className="confirm-draft-spacer" />
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setConfirmOpen(false)}
              disabled={confirmBusy !== null}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleConfirmSave()}
              disabled={confirmBusy !== null}
              data-autofocus
            >
              {confirmBusy === 'save' ? <Spinner size={14} /> : <Save size={15} />}
              Save draft
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
