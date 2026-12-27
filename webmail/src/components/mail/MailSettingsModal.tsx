import { useEffect, useState, type FormEvent } from 'react';
import { CalendarClock, Clock, Download, KeyRound, Mail, PenLine, Sparkles, X } from 'lucide-react';
import { Modal } from '../Modal';
import { Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { useAuth } from '../../context/AuthContext';
import { ApiError, apiGet, apiPost } from '../../lib/api';
import { textToHtml } from '../../lib/utils';

interface MailSettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** Hands off to the Import-mail flow (the connected-mailboxes dialog). */
  onImport?: () => void;
}

/** The linked mailboxes this dialog needs: id, address and where they live. */
interface LinkedMailbox {
  id: number;
  email: string;
  host: string;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

function htmlToPlain(html: string): string {
  if (!html) return '';
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ');
  try {
    const el = document.createElement('div');
    el.innerHTML = withBreaks;
    return (el.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return withBreaks.replace(/<[^>]+>/g, '').trim();
  }
}

export function MailSettingsModal({ open, onClose, onImport }: MailSettingsModalProps) {
  const { settings, updateSettings, user } = useAuth();
  const { toast } = useToast();
  const [signature, setSignature] = useState('');
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [autoReplySubject, setAutoReplySubject] = useState('');
  const [autoReplyBody, setAutoReplyBody] = useState('');
  const [undoSeconds, setUndoSeconds] = useState(5);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Email password: the linked mailboxes on THIS server (an externally
   * linked one keeps its provider's password), and the change flow. */
  const [linked, setLinked] = useState<LinkedMailbox[]>([]);
  const [pwAccount, setPwAccount] = useState<number | ''>('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSignature(htmlToPlain(settings.signatureHtml || ''));
    setAutoReplyEnabled(settings.autoReplyEnabled);
    setAutoReplySubject(settings.autoReplySubject || '');
    setAutoReplyBody(settings.autoReplyBody || '');
    setUndoSeconds(settings.undoSeconds ?? 5);
    setError(null);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPwError(null);
    let alive = true;
    apiGet<unknown>('/mail/accounts')
      .then((r) => {
        if (!alive) return;
        const raw = Array.isArray(r) ? r : ((r as { accounts?: LinkedMailbox[] })?.accounts || []);
        const mine = raw.filter((a) => a && a.host);
        setLinked(mine);
        const preferred =
          mine.find((a) => a.email === user?.email) || mine.find((a) => a.host === '127.0.0.1') || mine[0];
        setPwAccount(preferred ? preferred.id : '');
      })
      .catch(() => {
        if (alive) setLinked([]);
      });
    return () => {
      alive = false;
    };
  }, [open, settings, user]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await updateSettings({
        signatureHtml: signature.trim() ? textToHtml(signature) : '',
        autoReplyEnabled,
        autoReplySubject: autoReplySubject.trim(),
        autoReplyBody: autoReplyBody.trim(),
        undoSeconds,
      });
      toast('Mail settings saved.', { tone: 'success' });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const localLinked = linked.filter((a) => a.host === '127.0.0.1' || a.host === 'localhost');
  const externalLinked = linked.filter((a) => a.host !== '127.0.0.1' && a.host !== 'localhost');

  const changePassword = async () => {
    if (pwBusy) return;
    setPwError(null);
    if (newPassword.length < 8) {
      setPwError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('The two new passwords do not match.');
      return;
    }
    if (!pwAccount) {
      setPwError('Choose which mailbox to change.');
      return;
    }
    setPwBusy(true);
    try {
      const r = await apiPost<{ address: string }>('/auth/mailbox-password', {
        accountId: Number(pwAccount),
        currentPassword,
        password: newPassword,
      });
      toast(
        `Password for ${r.address} changed - it applies here, in Roundcube and in every other mail app.`,
        { tone: 'success' }
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setPwError(errorMessage(err));
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => (!saving ? onClose() : undefined)} size="lg" dismissible={!saving} labelledBy="mail-settings-title">
      <form className="settings-modal" onSubmit={submit}>
        <header className="dialog-head settings-head">
          <span className="dialog-icon">
            <Mail size={19} />
          </span>
          <div>
            <h2 id="mail-settings-title">Mail settings</h2>
            <p>Signature, vacation auto-reply, sending, your email password and importing another mailbox.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={saving} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="settings-body">
          <section className="settings-section">
            <div className="settings-section-head">
              <span className="settings-section-icon">
                <PenLine size={16} />
              </span>
              <div>
                <h3>Signature</h3>
                <p>Added automatically to new messages, replies and forwards.</p>
              </div>
            </div>
            <label className="settings-field">
              <span className="sr-only">Signature</span>
              <textarea
                className="settings-textarea"
                value={signature}
                onChange={(event) => setSignature(event.target.value)}
                rows={4}
                maxLength={2000}
                placeholder={'Best regards,\nYour Name'}
                disabled={saving}
              />
            </label>
            <p className="settings-hint">Plain text is fine — line breaks are kept. Leave empty for no signature.</p>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <span className="settings-section-icon">
                <Sparkles size={16} />
              </span>
              <div>
                <h3>Vacation auto-reply</h3>
                <p>Send an automatic reply to people who email you — at most once per sender every 24 hours.</p>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={autoReplyEnabled}
                  onChange={(event) => setAutoReplyEnabled(event.target.checked)}
                  disabled={saving}
                  aria-label="Enable auto-reply"
                />
                <span className="toggle-track" aria-hidden="true">
                  <span className="toggle-thumb" />
                </span>
              </label>
            </div>
            <div className={autoReplyEnabled ? 'settings-subgrid' : 'settings-subgrid is-disabled'}>
              <label className="settings-field">
                <span className="settings-label">Subject</span>
                <input
                  type="text"
                  className="settings-input"
                  value={autoReplySubject}
                  onChange={(event) => setAutoReplySubject(event.target.value)}
                  placeholder="Auto: I'm out of office"
                  maxLength={300}
                  disabled={saving || !autoReplyEnabled}
                />
              </label>
              <label className="settings-field">
                <span className="settings-label">Message</span>
                <textarea
                  className="settings-textarea"
                  value={autoReplyBody}
                  onChange={(event) => setAutoReplyBody(event.target.value)}
                  rows={4}
                  placeholder="Hi, I'm currently away and will reply when I'm back."
                  maxLength={4000}
                  disabled={saving || !autoReplyEnabled}
                />
              </label>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <span className="settings-section-icon">
                <CalendarClock size={16} />
              </span>
              <div>
                <h3>Undo window</h3>
                <p>After you hit Send, we hold the message briefly so you can take it back.</p>
              </div>
            </div>
            <div className="settings-choice-row" role="radiogroup" aria-label="Undo window">
              {[
                { value: 0, label: 'Off' },
                { value: 3, label: '3 seconds' },
                { value: 5, label: '5 seconds' },
                { value: 10, label: '10 seconds' },
                { value: 30, label: '30 seconds' },
              ].map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={undoSeconds === option.value}
                  className={`choice-chip${undoSeconds === option.value ? ' is-active' : ''}`}
                  onClick={() => setUndoSeconds(option.value)}
                  disabled={saving}
                >
                  <Clock size={13} />
                  {option.label}
                </button>
              ))}
            </div>
            <p className="settings-hint">
              During this window you can press Undo on the toast or cancel the send in Drafts. The message is delivered as soon as the timer ends.
            </p>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <span className="settings-section-icon">
                <KeyRound size={16} />
              </span>
              <div>
                <h3>Email password</h3>
                <p>Change the password of your linked mailbox - it applies here, in Roundcube and in every other mail app.</p>
              </div>
            </div>

            {linked.length === 0 ? (
              <p className="settings-hint">
                No mailbox is linked to this account yet - connect one under “Import email from another mailbox” below.
              </p>
            ) : localLinked.length === 0 ? (
              <p className="settings-hint">
                The linked mailbox lives on another server - change its password with that provider.
              </p>
            ) : (
              <>
                {localLinked.length > 1 && (
                  <label className="settings-field">
                    <span className="settings-label">Mailbox</span>
                    <select
                      className="settings-input"
                      value={pwAccount}
                      onChange={(event) => setPwAccount(Number(event.target.value))}
                      disabled={pwBusy}
                    >
                      {localLinked.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.email}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="settings-subgrid">
                  <label className="settings-field">
                    <span className="settings-label">Current password</span>
                    <input
                      type="password"
                      className="settings-input"
                      value={currentPassword}
                      onChange={(event) => setCurrentPassword(event.target.value)}
                      autoComplete="current-password"
                      placeholder="Your mailbox password"
                      maxLength={72}
                      disabled={pwBusy}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.preventDefault();
                      }}
                    />
                  </label>
                  <label className="settings-field">
                    <span className="settings-label">New password</span>
                    <input
                      type="password"
                      className="settings-input"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
                      autoComplete="new-password"
                      placeholder="At least 8 characters"
                      maxLength={72}
                      disabled={pwBusy}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.preventDefault();
                      }}
                    />
                  </label>
                </div>
                <label className="settings-field">
                  <span className="settings-label">Repeat new password</span>
                  <input
                    type="password"
                    className="settings-input"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                    placeholder="Type it again"
                    maxLength={72}
                    disabled={pwBusy}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.preventDefault();
                    }}
                  />
                </label>
                {externalLinked.length > 0 && (
                  <p className="settings-hint">
                    Also linked: {externalLinked.map((a) => a.email).join(', ')} - its password is set with that provider.
                  </p>
                )}
                <p className="settings-hint">
                  Forgot the current password? Your administrator can reset it from the control panel.
                </p>
                {pwError && (
                  <div className="form-error" role="alert">
                    {pwError}
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void changePassword()}
                  disabled={pwBusy}
                >
                  {pwBusy && <Spinner size={15} />}
                  Change password
                </button>
              </>
            )}
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <span className="settings-section-icon">
                <Download size={16} />
              </span>
              <div>
                <h3>Import email from another mailbox</h3>
                <p>
                  Connect an IMAP or POP3 mailbox - Gmail, another provider, another address on this server - and
                  its inbox is pulled into this account automatically, every minute.
                </p>
              </div>
            </div>
            <button type="button" className="btn btn-ghost" onClick={onImport}>
              <Download size={15} />
              Connect a mailbox…
            </button>
            <p className="settings-hint">
              Connected mailboxes are also manageable from Mailboxes in the sidebar. New addresses on this server
              never need connecting - they sign in here with their own password.
            </p>
          </section>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <footer className="dialog-actions settings-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving && <Spinner size={15} />}
            Save changes
          </button>
        </footer>
      </form>
    </Modal>
  );
}
