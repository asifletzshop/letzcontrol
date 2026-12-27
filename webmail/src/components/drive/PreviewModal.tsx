import { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Link2,
  Star,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { FileGlyph } from '../FileIcon';
import { EmptyState, Spinner } from '../Feedback';
import type { DriveItem } from '../../lib/types';
import {
  cx,
  fileExtension,
  formatBytes,
  formatShortDate,
  renderMarkdown,
} from '../../lib/utils';

interface PreviewModalProps {
  item: DriveItem;
  items: DriveItem[];
  onClose: () => void;
  onNavigate: (item: DriveItem) => void;
  onStar: (item: DriveItem) => void;
  onShare?: (item: DriveItem) => void;
}

type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'none';

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'xml', 'html', 'htm', 'js', 'mjs', 'ts', 'tsx', 'jsx',
  'css', 'yml', 'yaml', 'log', 'sh', 'py', 'sql',
]);

function previewKindFor(item: DriveItem): PreviewKind {
  const ext = fileExtension(item.name);
  const mime = (item.mime || '').toLowerCase();
  if (mime.startsWith('image/') || item.category === 'images') return 'image';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/') || TEXT_EXT.has(ext) || mime === 'application/json' || mime.includes('xml')) {
    return 'text';
  }
  return 'none';
}

/** A small, forgiving CSV parser used only for the preview table. */
function parseCsv(input: string, maxRows = 200): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (inQuotes) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
      if (rows.length >= maxRows) return rows;
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }
  return rows;
}

export function PreviewModal({ item, items, onClose, onNavigate, onStar, onShare }: PreviewModalProps) {
  const kind = useMemo(() => previewKindFor(item), [item]);
  const ext = fileExtension(item.name);
  const contentUrl = `/api/drive/items/${item.id}/content`;
  const [text, setText] = useState<string | null>(null);
  const [textError, setTextError] = useState(false);

  useEffect(() => {
    if (kind !== 'text') {
      setText(null);
      setTextError(false);
      return;
    }
    let cancelled = false;
    setText(null);
    setTextError(false);
    fetch(contentUrl, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not load preview');
        const body = await response.text();
        if (!cancelled) setText(body);
      })
      .catch(() => {
        if (!cancelled) setTextError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [contentUrl, kind]);

  const index = items.findIndex((candidate) => candidate.id === item.id);
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < items.length - 1;

  const textView = useMemo(() => {
    if (text == null) return null;
    if (ext === 'md' || ext === 'markdown') return { type: 'markdown' as const, value: renderMarkdown(text) };
    if (ext === 'json') {
      try {
        return { type: 'code' as const, value: JSON.stringify(JSON.parse(text), null, 2) };
      } catch {
        return { type: 'code' as const, value: text };
      }
    }
    if (ext === 'csv' || ext === 'tsv') {
      return { type: 'csv' as const, rows: parseCsv(ext === 'tsv' ? text.replace(/\t/g, ',') : text) };
    }
    return { type: 'code' as const, value: text };
  }, [text, ext]);

  return (
    <Modal
      open
      onClose={onClose}
      size="full"
      className="preview-panel"
      backdropClassName="preview-backdrop"
      labelledBy="preview-title"
    >
      <div className="preview">
        <header className="preview-head">
          <div className="preview-title-wrap">
            <FileGlyph name={item.name} mime={item.mime} category={item.category} size="md" />
            <div className="preview-title-text">
              <h2 id="preview-title">{item.name}</h2>
              <p>
                {formatBytes(item.size)}
                <span className="dot-sep">·</span>
                Updated {formatShortDate(item.updatedAt)}
                {item.shared && (
                  <>
                    <span className="dot-sep">·</span>
                    <span className="preview-shared">Shared link on</span>
                  </>
                )}
              </p>
            </div>
          </div>
          <div className="preview-actions">
            {items.length > 1 && index >= 0 && (
              <div className="preview-nav" aria-label="Browse files">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => hasPrev && onNavigate(items[index - 1])}
                  disabled={!hasPrev}
                  aria-label="Previous file"
                  title="Previous file"
                >
                  <ChevronLeft size={18} />
                </button>
                <span className="preview-counter">
                  {index + 1} / {items.length}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => hasNext && onNavigate(items[index + 1])}
                  disabled={!hasNext}
                  aria-label="Next file"
                  title="Next file"
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            )}
            <button
              type="button"
              className={cx('icon-btn preview-star', item.starred && 'is-starred')}
              onClick={() => onStar(item)}
              aria-label={item.starred ? 'Remove star' : 'Star file'}
              title={item.starred ? 'Remove star' : 'Star'}
              aria-pressed={item.starred}
            >
              <Star size={18} fill={item.starred ? 'currentColor' : 'none'} />
            </button>
            {onShare && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => onShare(item)}
                aria-label="Share file"
                title="Share"
              >
                <Link2 size={18} />
              </button>
            )}
            <a
              className="btn btn-primary btn-sm preview-download"
              href={`${contentUrl}?download=1`}
              download={item.name}
            >
              <Download size={15} />
              <span className="btn-label">Download</span>
            </a>
            <button
              type="button"
              className="icon-btn preview-close"
              onClick={onClose}
              aria-label="Close preview"
              title="Close (Esc)"
            >
              <X size={20} />
            </button>
          </div>
        </header>

        <div className={cx('preview-body', `preview-kind-${kind}`)}>
          {kind === 'image' && (
            <div className="preview-image-wrap">
              <img key={item.id} src={contentUrl} alt={item.name} className="preview-image" />
            </div>
          )}

          {kind === 'pdf' && (
            <iframe key={item.id} src={contentUrl} title={item.name} className="preview-pdf" />
          )}

          {kind === 'video' && (
            <div className="preview-media-wrap">
              <video key={item.id} src={contentUrl} controls className="preview-video">
                Your browser cannot play this video.
              </video>
            </div>
          )}

          {kind === 'audio' && (
            <div className="preview-audio-wrap">
              <FileGlyph name={item.name} mime={item.mime} category={item.category} size="xl" />
              <audio key={item.id} src={contentUrl} controls className="preview-audio" />
            </div>
          )}

          {kind === 'text' && (
            <div className="preview-doc-wrap">
              {textError && (
                <EmptyState
                  icon={<FileGlyph name={item.name} mime={item.mime} category={item.category} size="lg" />}
                  title="Couldn't load this preview"
                  description="The file may be too large or temporarily unavailable. Try downloading it instead."
                />
              )}
              {!textError && textView == null && (
                <div className="preview-loading">
                  <Spinner size={22} />
                  <span>Loading preview…</span>
                </div>
              )}
              {!textError && textView && textView.type === 'markdown' && (
                <article
                  className="preview-doc markdown-body"
                  // renderMarkdown sanitises with DOMPurify before returning HTML.
                  dangerouslySetInnerHTML={{ __html: textView.value }}
                />
              )}
              {!textError && textView && textView.type === 'code' && (
                <pre className="preview-pre">{textView.value}</pre>
              )}
              {!textError && textView && textView.type === 'csv' && (
                <div className="preview-table-wrap">
                  {textView.rows.length === 0 ? (
                    <p className="preview-empty-text">This spreadsheet is empty.</p>
                  ) : (
                    <table className="preview-table">
                      <thead>
                        <tr>
                          {textView.rows[0].map((cell, cellIndex) => (
                            <th key={cellIndex}>{cell}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {textView.rows.slice(1).map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.map((cell, cellIndex) => (
                              <td key={cellIndex}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          )}

          {kind === 'none' && (
            <EmptyState
              icon={<FileGlyph name={item.name} mime={item.mime} category={item.category} size="lg" />}
              title="No preview for this file type"
              description={`${item.name.split('.').pop()?.toUpperCase() || 'This'} files open in their own app. Download it to take a look.`}
            >
              <a className="btn btn-primary" href={`${contentUrl}?download=1`} download={item.name}>
                <Download size={16} />
                Download {formatBytes(item.size)}
              </a>
            </EmptyState>
          )}
        </div>
      </div>
    </Modal>
  );
}
