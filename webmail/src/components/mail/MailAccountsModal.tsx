import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Inbox,
  MailPlus,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { EmptyState, Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiDelete, apiGet, apiPost } from '../../lib/api';
import type { MailAccount, MailSyncResult } from '../../lib/types';
import { cx, formatFullDate, formatShortDate } from '../../lib/utils';

interface MailAccountsModalProps {
  open: boolean;
  onClose: () => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

const DEFAULT_PORTS: Record<'imap' | 'pop3', { secure: number; plain: number }> = {
  imap: { secure: 993, plain: 143 },
  pop3: { secure: 995, plain: 110 },
};

const EMPTY_FORM = {
  protocol: 'imap' as 'imap' | 'pop3',
  displayName: '',
  email: '',
  host: '',
  port: '993',
  secure: true,
  username: '',
  password: '',
};

export function MailAccountsModal({ open, onClose }: MailAccountsModalProps) {
  const { toast } = useToast();
  const [accounts, setAccounts] = useState<MailAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ accounts: MailAccount[] }>('/mail/accounts');
      setAccounts(data.accounts);
      if (data.accounts.length === 0) setFormOpen(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY_FORM);
    setFormError(null);
    setSyncingId(null);
    void load();
  }, [open, load]);

  const updateForm = (patch: Partial<typeof EMPTY_FORM>) => {
    setForm((previous) => {
      const next = { ...previous, ...patch };
      if (patch.protocol || patch.secure !== undefined) {
        const secure = next.secure;
        next.port = String(DEFAULT_PORTS[next.protocol][secure ? 'secure' : 'plain']);
      }
      return next;
    });
    setFormError(null);
  };

  const addAccount = async (event: FormEvent) => {
    event.preventDefault();
    if (adding) return;
    const host = form.host.trim();
    const username = form.username.trim();
    const email = form.email.trim() || username;
    if (!host) {
      setFormError('Enter the mail server hostname, e.g. imap.example.com.');
      return;
    }
    if (!username) {
      setFormError('Enter your mailbox username.');
      return;
    }
    if (!form.password) {
      setFormError('Enter your mailbox password or app password.');
      return;
    }
    setAdding(true);
    setFormError(null);
    try {
      const result = await apiPost<{ account: MailAccount; sync: MailSyncResult }>('/mail/accounts', {
        protocol: form.protocol,
        host,
        port: Number(form.port) || DEFAULT_PORTS[form.protocol][form.secure ? 'secure' : 'plain'],
        secure: form.secure,
        username,
        password: form.password,
        email,
        displayName: form.displayName.trim(),
      });
      setAccounts((list) => [...list, result.account]);
      setForm(EMPTY_FORM);
      setFormOpen(false);
      if (result.sync?.ok) {
        toast(
          `${result.account.protocol.toUpperCase()} mailbox connected — ${result.sync.added} new ${result.sync.added === 1 ? 'message' : 'messages'} synced.`,
          { tone: 'success' }
        );
      } else {
        toast(
          `Mailbox saved, but the first sync failed: ${result.sync?.error || result.account.lastError || 'could not connect.'}`,
          { tone: 'warning', duration: 8000 }
        );
      }
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  const syncNow = async (account: MailAccount) => {
    if (syncingId != null) return;
    setSyncingId(account.id);
    try {
      const result = await apiPost<{ account: MailAccount; sync: MailSyncResult }>(
        `/mail/accounts/${account.id}/sync`,
        {}
      );
      setAccounts((list) => list.map((item) => (item.id === account.id ? result.account : item)));
      if (result.sync.ok) {
        toast(
          result.sync.added > 0
            ? `Synced ${result.sync.added} new ${result.sync.added === 1 ? 'message' : 'messages'} from ${account.email}.`
            : 'Up to date — no new messages.',
          { tone: 'success' }
        );
      } else {
        toast(result.sync.error || 'Sync failed.', { tone: 'error', duration: 7000 });
      }
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setSyncingId(null);
    }
  };

  const removeAccount = async (account: MailAccount) => {
    try {
      await apiDelete(`/mail/accounts/${account.id}`);
      setAccounts((list) => list.filter((item) => item.id !== account.id));
      toast(`Removed ${account.email}. Messages already synced stay in your inbox.`, { tone: 'success' });
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  return (
    <Modal open={open} onClose={() => (!adding ? onClose() : undefined)} size="lg" dismissible={!adding} labelledBy="mail-accounts-title">
      <div className="settings-modal">
        <header className="dialog-head settings-head">
          <span className="dialog-icon">
            <Server size={19} />
          </span>
          <div>
            <h2 id="mail-accounts-title">Mailboxes (IMAP &amp; POP3)</h2>
            <p>Fetch mail from your other accounts into LetzMail. Messages are pulled periodically and on demand.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={adding} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="settings-body">
          {loading && accounts.length === 0 && (
            <div className="settings-loading">
              <Spinner size={18} />
              <span>Loading mailboxes…</span>
            </div>
          )}
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          {!loading && !error && accounts.length === 0 && !formOpen && (
            <EmptyState
              icon={<Inbox size={24} />}
              title="No external mailboxes yet"
              description="Connect an IMAP or POP3 mailbox to bring its inbox into LetzMail."
            >
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setFormOpen(true)}>
                <Plus size={15} />
                Add mailbox
              </button>
            </EmptyState>
          )}

          {accounts.length > 0 && (
            <ul className="account-list">
              {accounts.map((account) => (
                <li key={account.id} className="account-card">
                  <span className="account-glyph">
                    <Server size={17} />
                  </span>
                  <div className="account-info">
                    <div className="account-title-row">
                      <strong>{account.displayName || account.email}</strong>
                      <span className="protocol-badge">{account.protocol.toUpperCase()}</span>
                      {account.secure && <span className="protocol-badge is-secure">TLS</span>}
                    </div>
                    <span className="account-sub">
                      {account.email} · {account.username}@{account.host}:{account.port}
                    </span>
                    <span className="account-meta">
                      {account.lastError ? (
                        <span className="account-error">Last sync failed: {account.lastError}</span>
                      ) : account.lastSyncAt ? (
                        `Last synced ${formatShortDate(account.lastSyncAt)} at ${new Date(account.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                      ) : (
                        'Not synced yet'
                      )}
                    </span>
                  </div>
                  <div className="account-actions">
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      onClick={() => void syncNow(account)}
                      disabled={syncingId != null}
                      title={`Sync ${account.email} now`}
                    >
                      <RefreshCw size={14} className={cx(syncingId === account.id && 'is-spinning')} />
                      {syncingId === account.id ? 'Syncing…' : 'Sync now'}
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm icon-btn-danger"
                      onClick={() => void removeAccount(account)}
                      disabled={syncingId === account.id}
                      aria-label={`Remove ${account.email}`}
                      title="Remove mailbox"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {formOpen ? (
            <form className="account-form" onSubmit={addAccount}>
              <div className="account-form-head">
                <h3>
                  <MailPlus size={16} />
                  Add a mailbox
                </h3>
                {accounts.length > 0 && (
                  <button type="button" className="link-btn" onClick={() => setFormOpen(false)} disabled={adding}>
                    Cancel
                  </button>
                )}
              </div>
              <div className="account-form-grid">
                <label className="settings-field">
                  <span className="settings-label">Protocol</span>
                  <select
                    className="settings-input"
                    value={form.protocol}
                    onChange={(event) => updateForm({ protocol: event.target.value as 'imap' | 'pop3' })}
                    disabled={adding}
                  >
                    <option value="imap">IMAP (recommended)</option>
                    <option value="pop3">POP3</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span className="settings-label">Email address</span>
                  <input
                    type="email"
                    className="settings-input"
                    value={form.email}
                    onChange={(event) => updateForm({ email: event.target.value })}
                    placeholder="you@example.com"
                    disabled={adding}
                    autoComplete="off"
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Server host</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={form.host}
                    onChange={(event) => updateForm({ host: event.target.value })}
                    placeholder={form.protocol === 'imap' ? 'imap.example.com' : 'pop.example.com'}
                    disabled={adding}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Port</span>
                  <input
                    type="number"
                    className="settings-input"
                    value={form.port}
                    onChange={(event) => setForm({ ...form, port: event.target.value })}
                    min={1}
                    max={65535}
                    disabled={adding}
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Username</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={form.username}
                    onChange={(event) => updateForm({ username: event.target.value })}
                    placeholder="Usually your email address"
                    disabled={adding}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Password / app password</span>
                  <input
                    type="password"
                    className="settings-input"
                    value={form.password}
                    onChange={(event) => updateForm({ password: event.target.value })}
                    placeholder="Stored encrypted on this server"
                    disabled={adding}
                    autoComplete="new-password"
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Display name (optional)</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={form.displayName}
                    onChange={(event) => updateForm({ displayName: event.target.value })}
                    placeholder="Work inbox"
                    disabled={adding}
                    maxLength={80}
                  />
                </label>
                <label className="secure-check">
                  <input
                    type="checkbox"
                    checked={form.secure}
                    onChange={(event) => updateForm({ secure: event.target.checked })}
                    disabled={adding}
                  />
                  <span>
                    Use TLS/SSL
                    <small>Turn off only for a local test server.</small>
                  </span>
                </label>
              </div>
              {formError && (
                <div className="form-error" role="alert">
                  {formError}
                </div>
              )}
              <p className="settings-hint">
                Passwords are encrypted with AES-256-GCM before they are stored. Syncing pulls the newest messages from the Inbox and skips ones already imported.
              </p>
              <div className="dialog-actions">
                {accounts.length > 0 && (
                  <button type="button" className="btn btn-ghost" onClick={() => setFormOpen(false)} disabled={adding}>
                    Cancel
                  </button>
                )}
                <button type="submit" className="btn btn-primary" disabled={adding}>
                  {adding ? <Spinner size={14} /> : <Plus size={15} />}
                  {adding ? 'Connecting…' : 'Connect mailbox'}
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => {
                setForm(EMPTY_FORM);
                setFormError(null);
                setFormOpen(true);
              }}
            >
              <Plus size={15} />
              Add mailbox
            </button>
          )}
        </div>

        <footer className="settings-foot dialog-actions">
          <span className="settings-foot-note">Synced messages land in your Inbox and are checked again every minute while the server runs.</span>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={adding}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
