import { useEffect, useState, type FormEvent } from 'react';
import {
  Dices,
  Eye,
  EyeOff,
  HardDrive,
  Lock,
  Mail,
  PencilLine,
  User as UserIcon,
  UserPlus,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { Spinner } from '../Feedback';
import { apiPatch, apiPost } from '../../lib/api';
import type { AdminUser, UserRole } from '../../lib/types';
import { cx, formatBytes } from '../../lib/utils';
import {
  errorMessage,
  generatePassword,
  quotaBytesToGbInput,
  quotaGbToBytes,
} from './helpers';

interface UserFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  user: AdminUser | null;
  /** True when the account being edited is the signed-in administrator. */
  isSelf?: boolean;
  defaultQuota: number;
  onClose: () => void;
  onSaved: (user: AdminUser, info: { created: boolean; mailbox?: string | null }) => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function UserFormModal({
  open,
  mode,
  user,
  isSelf = false,
  defaultQuota,
  onClose,
  onSaved,
}: UserFormModalProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('member');
  const [useDefaultQuota, setUseDefaultQuota] = useState(true);
  const [quotaInput, setQuotaInput] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
    setShowPassword(false);
    if (mode === 'edit' && user) {
      setName(user.name);
      setEmail(user.email);
      setRole(user.role);
      setUseDefaultQuota(user.quotaBytes == null);
      setQuotaInput(quotaBytesToGbInput(user.quotaBytes, defaultQuota));
      setPassword('');
    } else {
      setName('');
      setEmail('');
      setRole('member');
      setUseDefaultQuota(true);
      setQuotaInput(quotaBytesToGbInput(null, defaultQuota));
      setPassword('');
    }
  }, [open, mode, user, defaultQuota]);

  const isEdit = mode === 'edit';
  const roleLocked = isEdit && isSelf;
  const quota = useDefaultQuota
    ? { bytes: null as number | null, error: null as string | null }
    : quotaGbToBytes(quotaInput);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;

    const cleanName = name.trim().replace(/\s+/g, ' ');
    if (cleanName.length < 2 || cleanName.length > 60) {
      setError('Name must be between 2 and 60 characters.');
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (!isEdit) {
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (password.length > 72) {
        setError('Password is too long (maximum 72 characters).');
        return;
      }
    }
    if (!useDefaultQuota && (quota.bytes == null || quota.error)) {
      setError(quota.error || 'Enter a valid storage limit.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (isEdit && user) {
        const result = await apiPatch<{ user: AdminUser }>(`/admin/users/${user.id}`, {
          name: cleanName,
          email: cleanEmail,
          role,
          quotaBytes: useDefaultQuota ? null : quota.bytes,
        });
        onSaved(result.user, { created: false });
      } else {
        const result = await apiPost<{ user: AdminUser; mailbox?: string | null }>('/admin/users', {
          name: cleanName,
          email: cleanEmail,
          role,
          password,
          quotaBytes: useDefaultQuota ? null : quota.bytes,
        });
        onSaved(result.user, { created: true, mailbox: result.mailbox ?? null });
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const handleGenerate = () => {
    setPassword(generatePassword(14));
    setShowPassword(true);
    setError(null);
  };

  return (
    <Modal
      open={open}
      onClose={() => (!busy ? onClose() : undefined)}
      size="md"
      dismissible={!busy}
      labelledBy="user-form-title"
    >
      <form className="admin-modal" onSubmit={handleSubmit} noValidate>
        <header className="dialog-head">
          <span className="dialog-icon">
            {isEdit ? <PencilLine size={19} /> : <UserPlus size={19} />}
          </span>
          <div className="dialog-head-text">
            <h2 id="user-form-title">{isEdit ? `Edit ${user?.name ?? 'account'}` : 'Add a teammate'}</h2>
            <p>
              {isEdit
                ? 'Update profile details, access level and storage limit.'
                : 'They get default folders, a welcome email and a starter Drive folder.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="admin-form-grid">
          <label className="field">
            <span className="field-label">Full name</span>
            <span className="field-control">
              <UserIcon size={17} />
              <input
                type="text"
                name="name"
                autoComplete="off"
                placeholder="Ada Lovelace"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
                maxLength={60}
                data-autofocus
              />
            </span>
          </label>

          <label className="field">
            <span className="field-label">Email address</span>
            <span className="field-control">
              <Mail size={17} />
              <input
                type="email"
                name="email"
                autoComplete="off"
                placeholder="ada@letzmail.dev"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
                maxLength={254}
                spellCheck={false}
              />
            </span>
          </label>
        </div>

        <div className="field">
          <span className="field-label" id="user-role-label">
            Access level
          </span>
          <div className="role-picker" role="radiogroup" aria-labelledby="user-role-label">
            <button
              type="button"
              role="radio"
              aria-checked={role === 'member'}
              className={cx('role-option', role === 'member' && 'is-selected')}
              onClick={() => setRole('member')}
              disabled={busy || roleLocked}
            >
              <span className="role-option-icon">
                <UserIcon size={17} />
              </span>
              <span className="role-option-text">
                <strong>Member</strong>
                <small>Mail and Drive with their own storage quota.</small>
              </span>
              <span className="role-radio" aria-hidden="true" />
            </button>
          </div>
          <p className="field-hint">
            Accounts here are always members - workspace administration belongs to the control panel admin of
            this server.
          </p>
          {roleLocked && (
            <span className="field-hint">You can&apos;t change your own access level.</span>
          )}
        </div>

        {!isEdit && (
          <div className="field">
            <label className="field-label" htmlFor="user-new-password">
              Temporary password
            </label>
            <div className="pw-row">
              <span className="field-control">
                <Lock size={17} />
                <input
                  id="user-new-password"
                  type={showPassword ? 'text' : 'password'}
                  name="new-password"
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                  maxLength={72}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="field-reveal"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
              <button
                type="button"
                className="btn btn-soft admin-generate-btn"
                onClick={handleGenerate}
                disabled={busy}
              >
                <Dices size={16} />
                Generate
              </button>
            </div>
            <span className="field-hint">
              Share it with them over a safe channel. You can reset it here at any time.
            </span>
          </div>
        )}

        <div className="field">
          <label className="field-label" htmlFor="user-quota">
            Storage quota
          </label>
          <span className={cx('field-control', useDefaultQuota && 'is-disabled')}>
            <HardDrive size={17} />
            <input
              id="user-quota"
              type="number"
              inputMode="decimal"
              min="0.001"
              max="1024"
              step="0.5"
              placeholder={String(Number((defaultQuota / 1024 ** 3).toFixed(3)))}
              value={useDefaultQuota ? '' : quotaInput}
              onChange={(event) => setQuotaInput(event.target.value)}
              disabled={busy || useDefaultQuota}
            />
            <span className="field-suffix">GB</span>
          </span>
          <label className="check-line">
            <input
              type="checkbox"
              checked={useDefaultQuota}
              onChange={(event) => {
                const checked = event.target.checked;
                setUseDefaultQuota(checked);
                if (!checked && !quotaInput.trim()) {
                  setQuotaInput(quotaBytesToGbInput(null, defaultQuota));
                }
              }}
              disabled={busy}
            />
            <span>
              <strong>Use workspace default</strong>
              <small>{formatBytes(defaultQuota)} per person</small>
            </span>
          </label>
          <span className={cx('field-hint', !useDefaultQuota && quota.error && 'is-error')}>
            {useDefaultQuota
              ? `Uses the workspace default of ${formatBytes(defaultQuota)}.`
              : quota.error
                ? quota.error
                : `This account can store up to ${formatBytes(quota.bytes ?? 0)}, including files in Trash.`}
          </span>
        </div>

        <footer className="admin-modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy && <Spinner size={15} />}
            {busy
              ? isEdit
                ? 'Saving…'
                : 'Creating…'
              : isEdit
                ? 'Save changes'
                : 'Create account'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
