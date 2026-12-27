import { Check, CircleAlert, CloudUpload, X } from 'lucide-react';
import { FileGlyph } from '../FileIcon';
import { Spinner } from '../Feedback';
import { cx, formatBytes } from '../../lib/utils';

export interface UploadTask {
  id: number;
  name: string;
  size: number;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
}

interface UploadPanelProps {
  uploads: UploadTask[];
  onDismiss: () => void;
}

export function UploadPanel({ uploads, onDismiss }: UploadPanelProps) {
  if (uploads.length === 0) return null;
  const active = uploads.filter((task) => task.status === 'uploading');
  const done = uploads.filter((task) => task.status === 'done');
  const failed = uploads.filter((task) => task.status === 'error');
  const finished = active.length === 0;

  let title: string;
  if (!finished) {
    title = uploads.length === 1 ? 'Uploading file…' : `Uploading ${done.length + 1} of ${uploads.length}…`;
  } else if (failed.length > 0 && done.length === 0) {
    title = uploads.length === 1 ? "Upload didn't finish" : 'Some uploads failed';
  } else if (failed.length > 0) {
    title = `${done.length} uploaded · ${failed.length} failed`;
  } else {
    title = `${done.length} ${done.length === 1 ? 'file' : 'files'} uploaded`;
  }

  return (
    <aside className={cx('upload-panel', finished && 'is-finished')} aria-label="Uploads">
      <header className="upload-head">
        <div className="upload-head-title">
          {finished ? (
            failed.length > 0 ? (
              <span className="upload-head-icon is-error">
                <CircleAlert size={16} />
              </span>
            ) : (
              <span className="upload-head-icon is-done">
                <Check size={15} strokeWidth={3} />
              </span>
            )
          ) : (
            <span className="upload-head-icon">
              <CloudUpload size={16} />
            </span>
          )}
          <span>{title}</span>
        </div>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          onClick={onDismiss}
          disabled={!finished}
          aria-label="Dismiss upload panel"
          title={finished ? 'Dismiss' : 'Uploads are still running'}
        >
          <X size={16} />
        </button>
      </header>
      <ul className="upload-list">
        {uploads.map((task) => (
          <li key={task.id} className={cx('upload-item', `is-${task.status}`)}>
            <FileGlyph name={task.name} size="sm" />
            <div className="upload-item-main">
              <div className="upload-item-top">
                <span className="upload-item-name" title={task.name}>
                  {task.name}
                </span>
                {task.status === 'uploading' && <span className="upload-item-pct">{task.progress}%</span>}
                {task.status === 'done' && (
                  <span className="upload-item-state is-done">
                    <Check size={13} strokeWidth={3} />
                  </span>
                )}
                {task.status === 'error' && (
                  <span className="upload-item-state is-error">
                    <CircleAlert size={14} />
                  </span>
                )}
              </div>
              {task.status === 'uploading' ? (
                <div
                  className="meter meter-thin"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={task.progress}
                >
                  <span style={{ width: `${Math.max(task.progress, 3)}%` }} />
                </div>
              ) : task.status === 'error' ? (
                <p className="upload-item-error">{task.error || 'Upload failed.'}</p>
              ) : (
                <p className="upload-item-meta">{formatBytes(task.size)}</p>
              )}
            </div>
            {task.status === 'uploading' && <Spinner size={13} className="upload-item-spinner" />}
          </li>
        ))}
      </ul>
    </aside>
  );
}
