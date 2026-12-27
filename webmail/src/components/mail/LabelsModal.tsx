import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, Tag, Trash2, X } from 'lucide-react';
import { Modal } from '../Modal';
import { EmptyState, Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '../../lib/api';
import type { Label } from '../../lib/types';
import { cx } from '../../lib/utils';

interface LabelsModalProps {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}

const COLORS = ['#3454f5', '#0e9384', '#d9480f', '#7c3aed', '#c2255c', '#b45309', '#475569', '#12805c'];

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

export function LabelsModal({ open, onClose, onChanged }: LabelsModalProps) {
  const { toast } = useToast();
  const [labels, setLabels] = useState<Label[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(COLORS[0]);
  const [editing, setEditing] = useState<Label | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ labels: Label[] }>('/mail/labels');
      setLabels(data.labels);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setName('');
    setColor(COLORS[0]);
    setEditing(null);
    setFormError(null);
    void load();
  }, [open, load]);

  const startEdit = (label: Label) => {
    setEditing(label);
    setName(label.name);
    setColor(label.color || COLORS[0]);
    setFormError(null);
  };

  const resetForm = () => {
    setEditing(null);
    setName('');
    setColor(COLORS[0]);
    setFormError(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Give the label a name.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        const result = await apiPatch<{ label: Label }>(`/mail/labels/${editing.id}`, { name: trimmed, color });
        setLabels((list) => list.map((item) => (item.id === editing.id ? { ...item, ...result.label } : item)));
        toast(`Label renamed to “${result.label.name}”.`, { tone: 'success' });
      } else {
        const result = await apiPost<{ label: Label }>('/mail/labels', { name: trimmed, color });
        setLabels((list) => [...list, { ...result.label, messageCount: 0 }].sort((a, b) => a.name.localeCompare(b.name)));
        toast(`Label “${result.label.name}” created.`, { tone: 'success' });
      }
      resetForm();
      onChanged();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (label: Label) => {
    if (deletingId != null) return;
    setDeletingId(label.id);
    try {
      await apiDelete(`/mail/labels/${label.id}`);
      setLabels((list) => list.filter((item) => item.id !== label.id));
      if (editing?.id === label.id) resetForm();
      toast(`Label “${label.name}” deleted. Messages are kept.`, { tone: 'success' });
      onChanged();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Modal open={open} onClose={() => (!saving ? onClose() : undefined)} size="md" dismissible={!saving} labelledBy="labels-title">
      <div className="settings-modal">
        <header className="dialog-head settings-head">
          <span className="dialog-icon">
            <Tag size={19} />
          </span>
          <div>
            <h2 id="labels-title">Labels</h2>
            <p>Group messages across folders with colour-coded labels.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={saving} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="settings-body">
          <form className="label-form" onSubmit={submit}>
            <div className="account-form-head">
              <h3>{editing ? `Edit “${editing.name}”` : 'New label'}</h3>
              {editing && (
                <button type="button" className="link-btn" onClick={resetForm} disabled={saving}>
                  Cancel edit
                </button>
              )}
            </div>
            <div className="label-form-row">
              <input
                type="text"
                className="settings-input"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
                placeholder="Label name, e.g. Work, Receipts, Travel"
                maxLength={32}
                disabled={saving}
                aria-label="Label name"
              />
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? <Spinner size={14} /> : editing ? <Check size={15} /> : <Plus size={15} />}
                {editing ? 'Save' : 'Add'}
              </button>
            </div>
            <div className="label-colors" role="radiogroup" aria-label="Label colour">
              {COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={color === swatch}
                  aria-label={`Colour ${swatch}`}
                  className={cx('label-swatch', color === swatch && 'is-active')}
                  style={{ background: swatch }}
                  onClick={() => setColor(swatch)}
                  disabled={saving}
                >
                  {color === swatch && <Check size={13} />}
                </button>
              ))}
            </div>
            {formError && (
              <div className="form-error" role="alert">
                {formError}
              </div>
            )}
          </form>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          {loading && labels.length === 0 && (
            <div className="settings-loading">
              <Spinner size={18} />
              <span>Loading labels…</span>
            </div>
          )}
          {!loading && !error && labels.length === 0 && (
            <EmptyState
              icon={<Tag size={24} />}
              title="No labels yet"
              description="Create your first label above, then add it to messages from the reader or bulk actions."
            />
          )}
          {labels.length > 0 && (
            <ul className="label-manage-list">
              {labels.map((label) => (
                <li key={label.id} className={cx('label-manage-row', editing?.id === label.id && 'is-active')}>
                  <span className="label-dot" style={{ background: label.color }} />
                  <span className="label-manage-name">{label.name}</span>
                  {typeof label.messageCount === 'number' && (
                    <span className="label-manage-count">
                      {label.messageCount} {label.messageCount === 1 ? 'message' : 'messages'}
                    </span>
                  )}
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => startEdit(label)}
                    aria-label={`Edit label ${label.name}`}
                    title="Edit label"
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm icon-btn-danger"
                    onClick={() => void remove(label)}
                    disabled={deletingId === label.id}
                    aria-label={`Delete label ${label.name}`}
                    title="Delete label"
                  >
                    {deletingId === label.id ? <Spinner size={13} /> : <Trash2 size={14} />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="settings-foot dialog-actions">
          <span className="settings-foot-note">Deleting a label never deletes the messages.</span>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
