import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { FilePenLine, Save, X } from 'lucide-react';
import { Modal } from '../Modal';
import { Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiPatch, apiPost } from '../../lib/api';
import type { DriveItem, StorageSummary } from '../../lib/types';

interface DocumentEditorModalProps {
  open: boolean;
  item: DriveItem | null;
  parentId: number | null;
  onClose: () => void;
  onSaved: (item: DriveItem, storage: StorageSummary) => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function DocumentEditorModal({
  open,
  item,
  parentId,
  onClose,
  onSaved,
}: DocumentEditorModalProps) {
  const { toast } = useToast();
  const [name, setName] = useState('Untitled.md');
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    if (!item) {
      setName('Untitled.md');
      setContent('');
      setLoading(false);
      return;
    }
    setName(item.name);
    setContent('');
    setLoading(true);
    let alive = true;
    fetch(`/api/drive/items/${item.id}/content`, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Couldn't load this document (${response.status}).`);
        return response.text();
      })
      .then((text) => {
        if (alive) setContent(text);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message || 'Could not load this document.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, item]);

  const size = useMemo(() => byteLength(content), [content]);
  const lineCount = useMemo(() => (content ? content.split('\n').length : 0), [content]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || loading) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Give this document a name.');
      return;
    }
    if (/[\\/]/.test(trimmed)) {
      setError('Names can’t contain slashes.');
      return;
    }
    if (size > 2_000_000) {
      setError('Documents are limited to 2 MB of text.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = item
        ? await apiPatch<{ item: DriveItem; storage: StorageSummary }>(
            `/drive/documents/${item.id}`,
            { name: trimmed, content }
          )
        : await apiPost<{ item: DriveItem; storage: StorageSummary }>('/drive/documents', {
            name: trimmed,
            content,
            parentId,
          });
      toast(
        item ? `Saved “${result.item.name}”.` : `Created “${result.item.name}”.`,
        { tone: 'success' }
      );
      onSaved(result.item, result.storage);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  const busy = loading || saving;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      size="lg"
      dismissible={!busy}
      className="modal-panel document-editor-modal"
      labelledBy="document-editor-title"
    >
      <form className="document-editor" onSubmit={submit}>
        <header className="dialog-head document-editor-head">
          <span className="dialog-icon">
            <FilePenLine size={19} />
          </span>
          <div className="dialog-head-text">
            <h2 id="document-editor-title">{item ? 'Edit document' : 'New document'}</h2>
            <p>
              {item
                ? 'Changes are saved as a new version of this file in LetzMail Drive.'
                : 'Write a Markdown, text or code file right in LetzMail Drive.'}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="Close document editor"
          >
            <X size={18} />
          </button>
        </header>

        <div className="document-editor-fields">
          <label className="field">
            <span className="field-label">File name</span>
            <span className="field-control">
              <input
                type="text"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                placeholder="e.g. Notes.md"
                maxLength={180}
                disabled={busy}
                data-autofocus={!item ? '' : undefined}
                spellCheck={false}
              />
            </span>
            <span className="field-hint">Keep an extension like .md, .txt or .json so previews work.</span>
          </label>
        </div>

        <div className="document-editor-body">
          {loading ? (
            <div className="document-editor-state">
              <Spinner size={22} />
              <span>Opening document…</span>
            </div>
          ) : (
            <textarea
              className="document-editor-textarea"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setError(null);
              }}
              placeholder="Start writing…"
              disabled={busy}
              spellCheck
              aria-label="Document content"
              data-autofocus={item ? '' : undefined}
            />
          )}
        </div>

        {error && (
          <div className="form-error document-editor-error" role="alert">
            {error}
          </div>
        )}

        <footer className="document-editor-foot">
          <span className="document-editor-meta">
            {lineCount > 0 ? `${lineCount} ${lineCount === 1 ? 'line' : 'lines'} · ` : ''}
            {size.toLocaleString()} bytes
          </span>
          <div className="dialog-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {saving ? <Spinner size={14} /> : <Save size={15} />}
              {saving ? 'Saving…' : item ? 'Save document' : 'Create document'}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
