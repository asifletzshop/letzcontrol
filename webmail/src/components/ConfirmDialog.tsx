import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Modal } from './Modal';
import { Spinner } from './Feedback';
import { cx } from '../lib/utils';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  return (
    <Modal open={open} onClose={() => (!busy ? onCancel() : undefined)} size="sm" dismissible={!busy}>
      <div className={cx('confirm-dialog', `tone-${tone}`)}>
        <div className="confirm-icon" aria-hidden="true">
          <TriangleAlert size={22} />
        </div>
        <div className="confirm-body">
          <h2>{title}</h2>
          {message && <p>{message}</p>}
          {children}
        </div>
      </div>
      <div className="confirm-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={cx('btn', tone === 'danger' ? 'btn-danger' : 'btn-primary')}
          onClick={onConfirm}
          disabled={busy}
          data-autofocus
        >
          {busy && <Spinner size={15} />}
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
