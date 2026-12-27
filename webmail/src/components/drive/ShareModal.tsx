import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Globe2,
  KeyRound,
  Link2,
  Mail,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { FileGlyph } from '../FileIcon';
import { Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiDelete, apiPost } from '../../lib/api';
import type { DriveItem } from '../../lib/types';
import { copyToClipboard, cx, formatBytes } from '../../lib/utils';

interface ShareModalProps {
  open: boolean;
  item: DriveItem | null;
  onClose: () => void;
  onItemChange: (item: DriveItem) => void;
  onSendEmail?: (item: DriveItem) => void;
}

type ExpiryChoice = 'never' | '1' | '7' | '30' | 'custom';

const EXPIRY_OPTIONS: { value: ExpiryChoice; label: string }[] = [
  { value: 'never', label: 'Never expires' },
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'custom', label: 'Custom date…' },
];

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function choiceForExpiry(iso: string | null | undefined): ExpiryChoice {
  if (!iso) return 'never';
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return 'never';
  const hours = (time - Date.now()) / 3_600_000;
  if (hours <= 36) return '1';
  if (hours > 36 && hours <= 24 * 10.5) return '7';
  if (hours > 24 * 10.5 && hours <= 24 * 45) return '30';
  return 'custom';
}

function formatExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function expiryLabel(iso: string): string {
  const time = new Date(iso).getTime() - Date.now();
  if (time <= 0) return 'Expired';
  const hours = Math.round(time / 3_600_000);
  if (hours < 1) {
    const mins = Math.max(1, Math.round(time / 60_000));
    return `in ${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
  }
  if (hours < 48) return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(hours / 24);
  return `in ${days} days`;
}

export function ShareModal({ open, item, onClose, onItemChange, onSendEmail }: ShareModalProps) {
  const { toast } = useToast();
  const [token, setToken] = useState<string | null>(null);
  const [itemState, setItemState] = useState<DriveItem | null>(item);
  const [expiryChoice, setExpiryChoice] = useState<ExpiryChoice>('never');
  const [customExpiry, setCustomExpiry] = useState('');
  const [creating, setCreating] = useState(false);
  const [updatingExpiry, setUpdatingExpiry] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [copied, setCopied] = useState(false);
  /* Password and download limit for the link. The password starts blank -
   * never pre-filled from the stored hash, which the server never sends. */
  const [sharePassword, setSharePassword] = useState('');
  const [shareMaxDownloads, setShareMaxDownloads] = useState('');
  const [savingProtection, setSavingProtection] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initKeyRef = useRef<string>('');

  useEffect(() => {
    if (!open || !item) {
      if (!open) initKeyRef.current = '';
      return;
    }
    const key = `${item.id}:${item.shareToken ?? ''}:${item.shareExpiresAt ?? ''}`;
    if (initKeyRef.current === key) return;
    initKeyRef.current = key;
    setToken(item.shared && item.shareToken ? item.shareToken : null);
    setItemState(item);
    const choice = choiceForExpiry(item.shareExpiresAt);
    setExpiryChoice(choice);
    if (item.shareExpiresAt) {
      const date = new Date(item.shareExpiresAt);
      setCustomExpiry(Number.isNaN(date.getTime()) ? '' : toLocalInputValue(date));
    } else {
      setCustomExpiry('');
    }
    setCreating(false);
    setUpdatingExpiry(false);
    setRevoking(false);
    setCopied(false);
    setError(null);
  }, [open, item]);

  const effective = itemState && item && itemState.id === item.id ? itemState : item;

  if (!effective) {
    return <Modal open={false} onClose={onClose}>{null}</Modal>;
  }

  /* Seed the protection fields from the item - the download LIMIT is safe to
   * show (it is not a secret), the password is only ever shown as "set". */
  useEffect(() => {
    if (!item) return;
    setShareMaxDownloads(item.shareMaxDownloads == null ? '' : String(item.shareMaxDownloads));
    setSharePassword('');
  }, [item?.id, item?.shareProtected, item?.shareMaxDownloads]);

  const shareUrl = token ? `${window.location.origin}/share/${token}` : '';
  const busy = creating || updatingExpiry || revoking;
  const currentExpiry = effective.shareExpiresAt ?? null;

  const buildExpiryPayload = (): Record<string, unknown> | null => {
    if (expiryChoice === 'never') return { expiresAt: null };
    if (expiryChoice === 'custom') {
      if (!customExpiry) {
        setError('Pick a date and time for the share link to expire.');
        return null;
      }
      const when = new Date(customExpiry);
      if (Number.isNaN(when.getTime())) {
        setError('Enter a valid expiry date and time.');
        return null;
      }
      if (when.getTime() <= Date.now() + 1000) {
        setError('Choose an expiry date and time in the future.');
        return null;
      }
      return { expiresAt: when.toISOString() };
    }
    return { expiresInDays: Number(expiryChoice) };
  };

  const applyPayload = (itemToUpdate: DriveItem, choice: ExpiryChoice) => {
    setItemState(itemToUpdate);
    setToken(itemToUpdate.shared && itemToUpdate.shareToken ? itemToUpdate.shareToken : null);
    setExpiryChoice(choice);
    if (itemToUpdate.shareExpiresAt) {
      setCustomExpiry(toLocalInputValue(new Date(itemToUpdate.shareExpiresAt)));
    }
    onItemChange(itemToUpdate);
  };

  const createLink = async () => {
    if (busy) return;
    setError(null);
    const payload = buildExpiryPayload();
    if (!payload) return;
    const protection = buildProtectionPayload();
    if (!protection) return;
    setCreating(true);
    try {
      const result = await apiPost<{ shareToken: string; path: string; item: DriveItem }>(
        `/drive/items/${effective.id}/share`,
        { ...payload, ...protection }
      );
      applyPayload(result.item, expiryChoice);
      setSharePassword('');
      toast(
        result.item.shareProtected ? 'Share link created — password required.' : 'Share link created.',
        { tone: 'success' }
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const updateExpiry = async () => {
    if (busy || !token) return;
    setError(null);
    const payload = buildExpiryPayload();
    if (!payload) return;
    setUpdatingExpiry(true);
    try {
      const result = await apiPost<{ shareToken: string; path: string; item: DriveItem }>(
        `/drive/items/${effective.id}/share`,
        payload
      );
      applyPayload(result.item, expiryChoice);
      toast(
        payload.expiresAt === null
          ? 'Expiry removed — this link no longer expires.'
          : 'Share link expiry updated.',
        { tone: 'success' }
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setUpdatingExpiry(false);
    }
  };

  /* Validate the protection fields. Shared by create and save so the two
   * paths cannot drift into accepting different things. Returns null after
   * putting the reason in `error`. */
  const buildProtectionPayload = (): { password: string; maxDownloads: number | null } | null => {
    const rawLimit = shareMaxDownloads.trim();
    let maxDownloads: number | null = null;
    if (rawLimit !== '') {
      const n = Number(rawLimit);
      if (!Number.isInteger(n) || n < 1 || n > 100000) {
        setError('Download limit must be a whole number between 1 and 100000, or blank for no limit.');
        return null;
      }
      maxDownloads = n;
    }
    if (sharePassword && sharePassword.length < 4) {
      setError('The share password must be at least 4 characters.');
      return null;
    }
    return { password: sharePassword, maxDownloads };
  };

  /* Save the password and the download limit on their own, separate from the
   * expiry: they are different decisions, and a person tightening one should
   * not have to re-pick the other to apply it. */
  const saveProtection = async () => {
    if (busy) return;
    setError(null);
    const protection = buildProtectionPayload();
    if (!protection) return;
    setSavingProtection(true);
    try {
      const result = await apiPost<{ shareToken: string; path: string; item: DriveItem }>(
        `/drive/items/${effective.id}/share`,
        protection
      );
      applyPayload(result.item, expiryChoice);
      setSharePassword('');
      toast(
        result.item.shareProtected
          ? 'Share protected — a password is now required.'
          : protection.maxDownloads == null
            ? 'Share protection removed — no password, no download limit.'
            : `Download limit set to ${protection.maxDownloads}.`,
        { tone: 'success' }
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSavingProtection(false);
    }
  };

  const copyLink = async () => {
    if (!shareUrl) return;
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      toast('Link copied to clipboard.', { tone: 'success' });
      window.setTimeout(() => setCopied(false), 2200);
    } else {
      toast('Could not copy automatically. Select the link and copy it manually.', { tone: 'error' });
    }
  };

  const stopSharing = async () => {
    if (busy) return;
    setRevoking(true);
    setError(null);
    try {
      const result = await apiDelete<{ ok: boolean; item: DriveItem }>(
        `/drive/items/${effective.id}/share`
      );
      setToken(null);
      setItemState(result.item);
      setExpiryChoice('never');
      setCustomExpiry('');
      setCopied(false);
      onItemChange(result.item);
      toast('Sharing turned off. The old link no longer works.', { tone: 'success' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRevoking(false);
    }
  };

  const expiryControls = (mode: 'create' | 'update') => (
    <div className="share-expiry">
      <div className="share-expiry-row">
        <label className="share-expiry-label" htmlFor={`share-expiry-choice-${mode}`}>
          <Clock size={15} />
          Link expires
        </label>
        <select
          id={`share-expiry-choice-${mode}`}
          className="share-expiry-select"
          value={expiryChoice}
          onChange={(event) => {
            setExpiryChoice(event.target.value as ExpiryChoice);
            setError(null);
            if (event.target.value === 'custom' && !customExpiry) {
              const date = new Date(Date.now() + 7 * 24 * 3_600_000);
              date.setMinutes(0, 0, 0);
              setCustomExpiry(toLocalInputValue(date));
            }
          }}
          disabled={busy}
          aria-label="Link expiry"
        >
          {EXPIRY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {expiryChoice === 'custom' && (
        <input
          type="datetime-local"
          className="share-expiry-custom"
          value={customExpiry}
          min={toLocalInputValue(new Date(Date.now() + 60_000))}
          onChange={(event) => {
            setCustomExpiry(event.target.value);
            setError(null);
          }}
          disabled={busy}
          aria-label="Custom expiry date and time"
        />
      )}
      <p className="share-expiry-hint">
        {mode === 'create'
          ? 'The link works until this time. Leave it on “Never expires” to keep it open.'
          : currentExpiry
            ? `Current link expires ${formatExpiry(currentExpiry)} (${expiryLabel(currentExpiry)}).`
            : 'Current link never expires. Pick a time to limit access.'}
      </p>
    </div>
  );

  const protectionControls = (
    <div className="share-expiry share-protection">
      <div className="share-expiry-row">
        <label className="share-expiry-label" htmlFor="share-password">
          <KeyRound size={15} />
          Password
        </label>
        <input
          id="share-password"
          type="text"
          className="share-expiry-select"
          value={sharePassword}
          onChange={(event) => {
            setSharePassword(event.target.value);
            setError(null);
          }}
          disabled={busy}
          placeholder={item?.shareProtected ? 'Password is set — type to change' : 'No password'}
          autoComplete="new-password"
          spellCheck={false}
          aria-label="Share password"
        />
      </div>
      <div className="share-expiry-row">
        <label className="share-expiry-label" htmlFor="share-downloads">
          <Download size={15} />
          Download limit
        </label>
        <input
          id="share-downloads"
          type="number"
          min={1}
          max={100000}
          className="share-expiry-select"
          value={shareMaxDownloads}
          onChange={(event) => {
            setShareMaxDownloads(event.target.value);
            setError(null);
          }}
          disabled={busy}
          placeholder="No limit"
          aria-label="Download limit"
        />
      </div>
      <p className="share-expiry-hint">
        {item?.shareProtected || sharePassword
          ? 'Visitors must enter this password before the file is shown or downloaded.'
          : 'Leave blank to let anyone with the link open it.'}{' '}
        {item?.shareMaxDownloads
          ? `${Math.max(0, item.shareMaxDownloads - (item.shareDownloads ?? 0))} download(s) left.`
          : 'A blank limit means unlimited downloads.'}
      </p>
      {token && (
        <div className="share-expiry-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void saveProtection()}
            disabled={busy}
          >
            {savingProtection ? <Spinner size={15} /> : <ShieldCheck size={16} />}
            {savingProtection ? 'Saving…' : 'Save protection'}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={() => (!busy ? onClose() : undefined)}
      size="md"
      dismissible={!busy}
      labelledBy="share-title"
    >
      <div className="share-modal">
        <header className="dialog-head">
          <span className="dialog-icon">
            <Link2 size={19} />
          </span>
          <div className="dialog-head-text">
            <h2 id="share-title">Share “{effective.name}”</h2>
            <p>Create a public link that lets anyone view and download this file.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="share-file">
          <FileGlyph name={effective.name} mime={effective.mime} category={effective.category} size="md" />
          <div>
            <strong>{effective.name}</strong>
            <span>
              {formatBytes(effective.size)} · Updated{' '}
              {new Date(effective.updatedAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </span>
          </div>
        </div>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        {!token ? (
          <div className="share-empty">
            <div className="share-empty-art" aria-hidden="true">
              <Globe2 size={26} />
            </div>
            <h3>Link sharing is off</h3>
            <p>
              Only you can open this file right now. Create a link and anyone who has it can view and
              download the file — no LetzMail account needed.
            </p>
            {expiryControls('create')}
            {protectionControls}
            <button type="button" className="btn btn-primary" onClick={() => void createLink()} disabled={busy}>
              {creating ? <Spinner size={15} /> : <Link2 size={16} />}
              {creating ? 'Creating link…' : 'Create share link'}
            </button>
          </div>
        ) : (
          <>
            <div className="share-live">
              <div className="share-live-head">
                <span className="share-live-badge">
                  <span className="share-live-dot" />
                  Link sharing is on
                </span>
                <span className="share-live-perm">Anyone with the link can view</span>
              </div>
              <div className="share-link-row">
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  aria-label="Share link"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <button type="button" className="btn btn-primary share-copy" onClick={() => void copyLink()}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                  {copied ? 'Copied' : 'Copy link'}
                </button>
              </div>
              <div className={cx('share-expiry-status', currentExpiry && 'has-expiry')}>
                <Clock size={14} />
                {currentExpiry ? (
                  <span>
                    Expires <strong>{formatExpiry(currentExpiry)}</strong> ({expiryLabel(currentExpiry)})
                  </span>
                ) : (
                  <span>This link never expires.</span>
                )}
              </div>
              {expiryControls('update')}
              {protectionControls}
              <div className="share-expiry-actions">
                <button
                  type="button"
                  className="btn btn-soft btn-sm"
                  onClick={() => void updateExpiry()}
                  disabled={busy}
                >
                  {updatingExpiry ? <Spinner size={14} /> : <Clock size={15} />}
                  {updatingExpiry ? 'Updating…' : 'Update expiry'}
                </button>
              </div>
            </div>

            <div className="share-actions-row">
              <a
                className="btn btn-ghost btn-sm"
                href={shareUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={15} />
                Preview public page
              </a>
              {onSendEmail && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    onClose();
                    onSendEmail(effective);
                  }}
                >
                  <Mail size={15} />
                  Send file by email
                </button>
              )}
            </div>

            <div className="share-danger-zone">
              <div>
                <strong>Stop sharing</strong>
                <span>The link will stop working straight away.</span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-danger-text"
                onClick={() => void stopSharing()}
                disabled={busy}
              >
                {revoking ? <Spinner size={14} /> : <ShieldOff size={15} />}
                {revoking ? 'Turning off…' : 'Stop sharing'}
              </button>
            </div>
          </>
        )}

        <footer className="share-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
