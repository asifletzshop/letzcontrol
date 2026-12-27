import { useEffect, useState, type FormEvent } from 'react';
import { Dices, Eye, EyeOff, KeyRound, Lock, X } from 'lucide-react';
import { Modal } from '../Modal';
import { Avatar } from '../Avatar';
import { Spinner } from '../Feedback';
import { apiPatch } from '../../lib/api';
import type { AdminUser } from '../../lib/types';
import { errorMessage, generatePassword } from './helpers';

interface ResetPasswordModalProps {
  open: boolean;
  user: AdminUser | null;
  isSelf?: boolean;
  onClose: () => void;
  onDone: (user: AdminUser, info: { sessionsRevoked: boolean }) => void;
}

export function ResetPasswordModal({ open, user, isSelf = false, onClose, onDone }: ResetPasswordModalProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPassword('');
    setShowPassword(false);
    setError(null);
    setBusy(false);
  }, [open, user?.id]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !user) return;
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password.length > 72) {
      setError('Password is too long (maximum 72 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await apiPatch<{ user: AdminUser; sessionsRevoked: boolean }>(
        `/admin/users/${user.id}`,
        { password }
      );
      onDone(result.user, { sessionsRevoked: result.sessionsRevoked });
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
      size="sm"
      dismissible={!busy}
      labelledBy="reset-password-title"
    >
      <form className="admin-modal" onSubmit={handleSubmit} noValidate>
        <header className="dialog-head">
          <span className="dialog-icon">
            <KeyRound size={19} />
          </span>
          <div className="dialog-head-text">
            <h2 id="reset-password-title">Reset password</h2>
            <p>
              {isSelf
                ? 'Choose a new password for your own account.'
                : 'Set a new password for this teammate.'}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        {user && (
          <div className="admin-target-card">
            <Avatar name={user.name} email={user.email} color={user.avatarColor} size={36} />
            <div>
              <strong>{user.name}</strong>
              <span>{user.email}</span>
            </div>
          </div>
        )}

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <div className="field">
          <label className="field-label" htmlFor="reset-password-input">
            New password
          </label>
          <div className="pw-row">
            <span className="field-control">
              <Lock size={17} />
              <input
                id="reset-password-input"
                type={showPassword ? 'text' : 'password'}
                name="new-password"
                autoComplete="new-password"
                placeholder="At least 8 characters"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
                maxLength={72}
                spellCheck={false}
                data-autofocus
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
            <button type="button" className="btn btn-soft admin-generate-btn" onClick={handleGenerate} disabled={busy}>
              <Dices size={16} />
              Generate
            </button>
          </div>
        </div>

        <p className="admin-callout">
          {isSelf
            ? 'Saving signs you out on every other device. You stay signed in here.'
            : `Saving signs ${user?.name ?? 'this teammate'} out of every active session immediately.`}
        </p>

        <footer className="admin-modal-foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !user}>
            {busy && <Spinner size={15} />}
            {busy ? 'Updating…' : 'Update password'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
