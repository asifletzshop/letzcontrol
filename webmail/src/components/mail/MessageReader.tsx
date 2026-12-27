import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  CloudUpload,
  Download,
  Eye,
  FileQuestion,
  Folder,
  FolderInput,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Reply,
  ReplyAll,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { Avatar } from '../Avatar';
import { FileGlyph } from '../FileIcon';
import { EmptyState, Spinner } from '../Feedback';
import { Modal } from '../Modal';
import { Menu, type MenuEntry } from '../Menu';
import type { Attachment, Label, MailFolder, MessageFull } from '../../lib/types';
import {
  addressName,
  cx,
  formatBytes,
  formatFullDate,
  recipientsSummary,
  sanitizeRichHtml,
  textToHtml,
} from '../../lib/utils';

interface MessageReaderProps {
  message: MessageFull | null;
  loading: boolean;
  error: string | null;
  folders: MailFolder[];
  labels: Label[];
  savingAttachmentId: number | null;
  onRetry: () => void;
  onClose: () => void;
  onStar: () => void;
  onReply: () => void;
  onReplyAll: () => void;
  onForward: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onDeleteForever: () => void;
  onMarkUnread: () => void;
  onMove: (folderId: number) => void;
  onToggleLabel: (labelId: number, add: boolean) => void;
  onSaveToDrive: (attachment: Attachment) => void;
}

type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'sandbox' | 'other';

function extensionOf(name: string): string {
  const parts = String(name || '').toLowerCase().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

function previewKindFor(attachment: Attachment): PreviewKind {
  const mime = (attachment.mime || '').toLowerCase();
  const ext = extensionOf(attachment.name);
  // Active content (HTML, SVG, XML, JS) is rendered only inside a sandboxed
  // iframe with scripts disabled by the server's CSP.
  if (
    /^(text\/html|image\/svg\+xml|application\/(xhtml\+xml|xml|javascript|x-javascript))/i.test(mime) ||
    ['html', 'htm', 'xhtml', 'svg', 'xml', 'js', 'mjs'].includes(ext)
  ) {
    return 'sandbox';
  }
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico'].includes(ext)) {
    return 'image';
  }
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext)) return 'video';
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(ext)) return 'audio';
  if (
    mime === 'application/json' ||
    mime.startsWith('text/') ||
    ['txt', 'md', 'markdown', 'json', 'csv', 'log', 'yaml', 'yml'].includes(ext)
  ) {
    return 'text';
  }
  return 'other';
}

function inlineAttachmentUrl(id: number): string {
  return `/api/mail/attachments/${id}/download?inline=1`;
}

function downloadAttachmentUrl(id: number): string {
  return `/api/mail/attachments/${id}/download`;
}

function formatScheduled(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function AttachmentPreviewModal({
  attachment,
  onClose,
}: {
  attachment: Attachment | null;
  onClose: () => void;
}) {
  const kind = attachment ? previewKindFor(attachment) : 'other';
  const [text, setText] = useState('');
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState<string | null>(null);

  useEffect(() => {
    if (!attachment) return;
    setText('');
    setTextError(null);
    if (previewKindFor(attachment) !== 'text') {
      setTextLoading(false);
      return;
    }
    if (attachment.size > 1024 * 1024) {
      setTextLoading(false);
      setTextError('This file is larger than 1 MB — download it to read it in full.');
      return;
    }
    let alive = true;
    setTextLoading(true);
    fetch(inlineAttachmentUrl(attachment.id), { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Couldn't load preview (${response.status}).`);
        return response.text();
      })
      .then((value) => {
        if (alive) setText(value);
      })
      .catch((err: Error) => {
        if (alive) setTextError(err.message || 'Could not load preview.');
      })
      .finally(() => {
        if (alive) setTextLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [attachment]);

  if (!attachment) return null;
  const inlineUrl = inlineAttachmentUrl(attachment.id);
  const ext = extensionOf(attachment.name).toUpperCase();

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      className="modal-panel attachment-preview-modal"
      labelledBy="attachment-preview-title"
    >
      <div className="attachment-preview">
        <header className="attachment-preview-head">
          <FileGlyph name={attachment.name} mime={attachment.mime} size="md" />
          <div className="attachment-preview-title">
            <h2 id="attachment-preview-title">{attachment.name}</h2>
            <span>
              {ext ? `${ext} · ` : ''}
              {formatBytes(attachment.size)}
            </span>
          </div>
          <a
            className="btn btn-soft btn-sm"
            href={downloadAttachmentUrl(attachment.id)}
            download={attachment.name}
          >
            <Download size={15} />
            <span className="btn-label">Download</span>
          </a>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close preview"
            title="Close (Esc)"
          >
            <X size={18} />
          </button>
        </header>

        <div className="attachment-preview-body">
          {kind === 'image' && (
            <img className="attachment-preview-image" src={inlineUrl} alt={attachment.name} />
          )}
          {kind === 'pdf' && (
            <iframe className="attachment-preview-frame" src={inlineUrl} title={attachment.name} />
          )}
          {kind === 'video' && (
            <video className="attachment-preview-video" src={inlineUrl} controls preload="metadata">
              Your browser cannot play this video.
            </video>
          )}
          {kind === 'audio' && (
            <div className="attachment-preview-audio">
              <FileGlyph name={attachment.name} mime={attachment.mime} size="lg" />
              <audio src={inlineUrl} controls preload="metadata">
                Your browser cannot play this audio file.
              </audio>
            </div>
          )}
          {kind === 'sandbox' && (
            <iframe
              className="attachment-preview-frame"
              src={inlineUrl}
              title={attachment.name}
              sandbox=""
            />
          )}
          {kind === 'text' && (
            <>
              {textLoading && (
                <div className="attachment-preview-state">
                  <Spinner size={20} />
                  <span>Loading preview…</span>
                </div>
              )}
              {!textLoading && textError && (
                <div className="attachment-preview-state">
                  <CircleAlert size={22} />
                  <span>{textError}</span>
                </div>
              )}
              {!textLoading && !textError && <pre className="attachment-preview-text">{text}</pre>}
            </>
          )}
          {kind === 'other' && (
            <div className="attachment-preview-state">
              <FileQuestion size={28} />
              <span>This file type can't be previewed here. Download it to open it.</span>
              <a
                className="btn btn-primary btn-sm"
                href={downloadAttachmentUrl(attachment.id)}
                download={attachment.name}
              >
                <Download size={15} />
                Download
              </a>
            </div>
          )}
        </div>

        {kind === 'sandbox' && (
          <p className="attachment-preview-note">
            Previewed in a sandbox — scripts and external resources are blocked.
          </p>
        )}
      </div>
    </Modal>
  );
}

export function MessageReader({
  message,
  loading,
  error,
  folders,
  labels,
  savingAttachmentId,
  onRetry,
  onClose,
  onStar,
  onReply,
  onReplyAll,
  onForward,
  onArchive,
  onTrash,
  onRestore,
  onDeleteForever,
  onMarkUnread,
  onMove,
  onToggleLabel,
  onSaveToDrive,
}: MessageReaderProps) {
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);

  const safeHtml = useMemo(() => {
    if (!message) return '';
    const clean = sanitizeRichHtml(message.bodyHtml || '');
    if (clean.trim()) return clean;
    return textToHtml(message.bodyText || '');
  }, [message]);

  if (loading) {
    return (
      <section className="mail-reader is-open" aria-busy="true" aria-label="Loading message">
        <div className="reader-loading">
          <Spinner size={22} />
          <div className="reader-skeleton">
            <span className="skeleton skeleton-line w-70 tall" />
            <div className="reader-skeleton-meta">
              <span className="skeleton skeleton-avatar lg" />
              <div className="msg-skeleton-lines">
                <span className="skeleton skeleton-line w-40" />
                <span className="skeleton skeleton-line w-25" />
              </div>
            </div>
            <span className="skeleton skeleton-line w-95" />
            <span className="skeleton skeleton-line w-85" />
            <span className="skeleton skeleton-line w-90" />
            <span className="skeleton skeleton-line w-60" />
          </div>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="mail-reader is-open">
        <div className="reader-mobile-bar mobile-only">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            <ArrowLeft size={17} />
            Back
          </button>
        </div>
        <EmptyState
          icon={<CircleAlert size={26} />}
          title="Couldn't open this message"
          description={error}
        >
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Try again
          </button>
        </EmptyState>
      </section>
    );
  }

  if (!message) {
    return (
      <section className="mail-reader reader-placeholder" aria-label="Message reader">
        <div className="reader-placeholder-art" aria-hidden="true">
          <span className="placeholder-envelope">
            <Mail size={34} />
          </span>
          <span className="placeholder-spark spark-a" />
          <span className="placeholder-spark spark-b" />
          <span className="placeholder-spark spark-c" />
        </div>
        <h2>Pick a message to read</h2>
        <p>Choose something from the list and it will open right here, calm and spacious.</p>
        <div className="placeholder-hints">
          <span>
            <kbd>R</kbd> Reply
          </span>
          <span>
            <kbd>E</kbd> Archive
          </span>
          <span>
            <kbd>C</kbd> Compose
          </span>
        </div>
      </section>
    );
  }

  const role = message.folder.role;
  const isTrash = role === 'trash';
  const isSpam = role === 'spam';
  const isArchive = role === 'archive';
  const isDraft = role === 'drafts';

  const attachedLabels = message.labels ?? [];
  const attachedIds = new Set(attachedLabels.map((label) => label.id));

  const moveTargets = folders.filter(
    (folder) => folder.role !== 'drafts' && folder.role !== 'trash' && folder.id !== message.folder.id
  );
  const moveEntries: MenuEntry[] = moveTargets.length
    ? [
        { type: 'header', label: 'Move to folder' },
        ...moveTargets.map((folder) => ({
          label: folder.name,
          icon: <Folder size={15} />,
          onClick: () => onMove(folder.id),
        })),
      ]
    : [{ type: 'header', label: 'No other folders available' }];

  const labelEntries: MenuEntry[] = labels.length
    ? [
        { type: 'header', label: 'Labels' },
        ...labels.map((label) => {
          const attached = attachedIds.has(label.id);
          return {
            label: label.name,
            hint: attached ? 'Remove' : 'Add',
            icon: (
              <span
                className="label-dot menu-label-dot"
                style={{ background: label.color }}
                aria-hidden="true"
              >
                {attached && <Check size={10} />}
              </span>
            ),
            onClick: () => onToggleLabel(label.id, !attached),
          };
        }),
      ]
    : [{ type: 'header', label: 'No labels yet — create one in the sidebar' }];

  const totalAttachmentSize = message.attachments.reduce((sum, item) => sum + item.size, 0);
  const showBcc = message.bcc.length > 0;

  return (
    <section className="mail-reader is-open" aria-label={message.subject || 'Message'}>
      <div className="reader-toolbar">
        <div className="reader-toolbar-group">
          <button type="button" className="icon-btn reader-back mobile-only" onClick={onClose} aria-label="Back to list">
            <ArrowLeft size={19} />
          </button>
          <button type="button" className="tool-btn" onClick={onReply} title="Reply (R)">
            <Reply size={16} />
            <span>Reply</span>
          </button>
          <button type="button" className="tool-btn" onClick={onReplyAll} title="Reply all (A)">
            <ReplyAll size={16} />
            <span>Reply all</span>
          </button>
          <button type="button" className="tool-btn" onClick={onForward} title="Forward (F)">
            <Forward size={16} />
            <span>Forward</span>
          </button>
        </div>
        <div className="reader-toolbar-group">
          {isTrash ? (
            <>
              <button type="button" className="tool-btn" onClick={onRestore} title="Restore to Inbox">
                <RotateCcw size={16} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                className="tool-btn tool-danger"
                onClick={onDeleteForever}
                title="Delete forever"
              >
                <Trash2 size={16} />
                <span>Delete forever</span>
              </button>
            </>
          ) : (
            <>
              {isSpam && (
                <button type="button" className="tool-btn" onClick={onRestore} title="Move back to Inbox">
                  <ShieldAlert size={16} />
                  <span>Not spam</span>
                </button>
              )}
              {!isDraft && (
                <button
                  type="button"
                  className="tool-btn tool-icon-only"
                  onClick={onMarkUnread}
                  title="Mark as unread"
                  aria-label="Mark as unread"
                >
                  <Mail size={17} />
                </button>
              )}
              <Menu
                align="end"
                label="Label message"
                items={labelEntries}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className={cx('tool-btn tool-icon-only', open && 'is-open')}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle();
                    }}
                    title="Labels"
                    aria-label="Labels"
                  >
                    <Tag size={17} />
                  </button>
                )}
              />
              <Menu
                align="end"
                label="Move message"
                items={moveEntries}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className={cx('tool-btn tool-icon-only', open && 'is-open')}
                    onClick={toggle}
                    title="Move to folder"
                    aria-label="Move to folder"
                  >
                    <FolderInput size={17} />
                  </button>
                )}
              />
              {!isArchive && !isSpam && (
                <button type="button" className="tool-btn" onClick={onArchive} title="Archive (E)">
                  <Archive size={16} />
                  <span>Archive</span>
                </button>
              )}
              <button
                type="button"
                className="tool-btn tool-danger"
                onClick={onTrash}
                title="Move to Trash"
              >
                <Trash2 size={16} />
                <span>Trash</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="reader-scroll">
        <header className="reader-head">
          <div className="reader-subject-row">
            <h1 className="reader-subject">{message.subject || '(no subject)'}</h1>
            <button
              type="button"
              className={cx('reader-star', message.isStarred && 'is-starred')}
              onClick={onStar}
              aria-label={message.isStarred ? 'Remove star' : 'Star message'}
              aria-pressed={message.isStarred}
              title={message.isStarred ? 'Remove star' : 'Star message'}
            >
              <Star size={21} fill={message.isStarred ? 'currentColor' : 'none'} />
            </button>
          </div>

          {(
            <div className="reader-label-row">
              {message.scheduledAt && (
                <span className="reader-badge reader-badge-scheduled">
                  <Clock size={13} />
                  Scheduled for {formatScheduled(message.scheduledAt)}
                </span>
              )}
              {message.isAutoReply && (
                <span className="reader-badge reader-badge-auto">
                  <Sparkles size={13} />
                  Auto-reply
                </span>
              )}
              {attachedLabels.map((label) => (
                <span
                  key={label.id}
                  className="reader-label-chip"
                  style={{ '--label-color': label.color } as CSSProperties}
                >
                  <span className="label-dot" style={{ background: label.color }} />
                  {label.name}
                  <button
                    type="button"
                    className="reader-label-remove"
                    onClick={() => onToggleLabel(label.id, false)}
                    aria-label={`Remove label ${label.name}`}
                    title={`Remove label ${label.name}`}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
              <Menu
                align="start"
                label="Edit labels"
                items={labelEntries}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className={cx('reader-label-add', open && 'is-open')}
                    onClick={toggle}
                  >
                    <Tag size={13} />
                    Labels
                    <ChevronDown size={12} />
                  </button>
                )}
              />
            </div>
          )}

          <div className="reader-meta">
            <Avatar
              name={addressName(message.from)}
              email={message.from.email}
              size={44}
              className="reader-avatar"
            />
            <div className="reader-meta-text">
              <div className="reader-from">
                <strong>{addressName(message.from)}</strong>
                {message.from.name && <span>&lt;{message.from.email}&gt;</span>}
              </div>
              <div
                className="reader-to"
                title={`to ${recipientsSummary(message.to)}${message.cc.length ? ` · cc ${recipientsSummary(message.cc)}` : ''}${showBcc ? ` · bcc ${recipientsSummary(message.bcc)}` : ''}`}
              >
                to {recipientsSummary(message.to) || 'undisclosed recipients'}
                {message.cc.length > 0 && <span> · cc {recipientsSummary(message.cc)}</span>}
                {showBcc && <span> · bcc {recipientsSummary(message.bcc)}</span>}
              </div>
            </div>
            <time className="reader-date" dateTime={message.createdAt}>
              {formatFullDate(message.createdAt)}
            </time>
          </div>
        </header>

        <div
          className="reader-body email-html"
          // sanitizeRichHtml runs the HTML through DOMPurify before rendering.
          dangerouslySetInnerHTML={{ __html: safeHtml }}
        />

        {message.attachments.length > 0 && (
          <div className="reader-attachments">
            <div className="attachments-head">
              <h3>
                {message.attachments.length}{' '}
                {message.attachments.length === 1 ? 'attachment' : 'attachments'}
              </h3>
              <span>{formatBytes(totalAttachmentSize)}</span>
            </div>
            <ul className="attachment-list">
              {message.attachments.map((attachment) => {
                const busy = savingAttachmentId === attachment.id;
                return (
                  <li key={attachment.id} className="attachment-card">
                    <FileGlyph name={attachment.name} mime={attachment.mime} size="md" />
                    <div className="attachment-info">
                      <button
                        type="button"
                        className="attachment-name attachment-name-btn"
                        title={`Preview ${attachment.name}`}
                        onClick={() => setPreviewAttachment(attachment)}
                      >
                        {attachment.name}
                      </button>
                      <span className="attachment-size">
                        {formatBytes(attachment.size)}
                        {attachment.source === 'drive' ? ' · from Drive' : ''}
                      </span>
                    </div>
                    <div className="attachment-actions">
                      <button
                        type="button"
                        className="btn btn-soft btn-sm attachment-btn"
                        onClick={() => setPreviewAttachment(attachment)}
                        title={`Preview ${attachment.name}`}
                      >
                        <Eye size={15} />
                        <span className="attach-btn-label">Preview</span>
                      </button>
                      <a
                        className="btn btn-ghost btn-sm attachment-btn"
                        href={downloadAttachmentUrl(attachment.id)}
                        download={attachment.name}
                        title={`Download ${attachment.name}`}
                      >
                        <Download size={15} />
                        <span className="attach-btn-label">Download</span>
                      </a>
                      <button
                        type="button"
                        className="btn btn-soft btn-sm attachment-btn"
                        onClick={() => onSaveToDrive(attachment)}
                        disabled={busy}
                        title="Save a copy to LetzMail Drive"
                      >
                        {busy ? <Spinner size={14} /> : <CloudUpload size={15} />}
                        <span className="attach-btn-label">{busy ? 'Saving…' : 'Save to Drive'}</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <AttachmentPreviewModal
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
    </section>
  );
}
