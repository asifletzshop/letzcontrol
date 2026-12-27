import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Clock, Download, FileQuestion, ShieldCheck } from 'lucide-react';
import { Logo } from '../components/Logo';
import { FileGlyph, fileVisual } from '../components/FileIcon';
import { Spinner } from '../components/Feedback';
import { apiGet, apiPost } from '../lib/api';
import type { PublicShareInfo } from '../lib/types';
import {
  fileExtension,
  formatBytes,
  formatDateLong,
  renderMarkdown,
} from '../lib/utils';

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp']);
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'xml', 'html', 'htm', 'js', 'ts', 'css', 'yml', 'yaml', 'log']);

type PreviewKind = 'image' | 'pdf' | 'video' | 'audio' | 'text' | 'none';

function formatExpiresAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function previewKindFor(info: PublicShareInfo): PreviewKind {
  /* A password-protected link reports only that a password is needed - no
   * name, no mime - so there is nothing to pick a preview kind from until
   * it has been opened. */
  if (info.needsPassword) return 'none';
  const ext = fileExtension(info.name);
  const mime = info.mime.toLowerCase();
  if (mime.startsWith('image/') || IMAGE_EXT.has(ext)) return 'image';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (TEXT_EXT.has(ext) || mime.startsWith('text/') || mime === 'application/json') return 'text';
  return 'none';
}

export function SharePage() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<PublicShareInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState(false);
  /* Password-protected link: shown until the password is entered. */
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setInfo(null);
    setTextContent(null);
    setTextError(false);
    setNeedsPassword(false);
    setPassword('');
    setUnlockError(null);

    apiGet<{ share: PublicShareInfo }>(`/public/share/${encodeURIComponent(token)}`)
      .then((data) => {
        if (cancelled) return;
        setInfo(data.share);
        setNeedsPassword(Boolean(data.share.needsPassword));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message || 'This link is invalid or has been turned off.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  /* Open a password-protected link. The cookie the server sets is what the
   * content and download URLs then rely on, so the whole page is reloaded
   * from a fresh fetch rather than patched in place. */
  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    if (unlocking) return;
    setUnlockError(null);
    setUnlocking(true);
    try {
      const result = await apiPost<{ ok: boolean }>(
        `/public/share/${encodeURIComponent(token)}/unlock`,
        { password }
      );
      if (result.ok) {
        setPassword('');
        const fresh = await apiGet<{ share: PublicShareInfo }>(
          `/public/share/${encodeURIComponent(token)}`
        );
        setInfo(fresh.share);
        setNeedsPassword(Boolean(fresh.share.needsPassword));
        if (fresh.share.needsPassword) setUnlockError('That password is not correct.');
      }
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : 'That password is not correct.');
    } finally {
      setUnlocking(false);
    }
  };

  const kind = useMemo(() => (info ? previewKindFor(info) : 'none'), [info]);
  const contentUrl = `/api/public/share/${encodeURIComponent(token)}/content`;
  const downloadUrl = `${contentUrl}?download=1`;

  useEffect(() => {
    if (!info || kind !== 'text') return;
    let cancelled = false;
    setTextContent(null);
    setTextError(false);
    fetch(contentUrl, { credentials: 'omit' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Could not load preview');
        const text = await response.text();
        if (!cancelled) setTextContent(text);
      })
      .catch(() => {
        if (!cancelled) setTextError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [info, kind, contentUrl]);

  useEffect(() => {
    /* Not set for a locked link: there is no name to show yet, and a title
     * of "undefined · Shared with…" would leak that much at least. */
    if (info && !info.needsPassword) document.title = `${info.name} · Shared with LetzMail Drive`;
    return () => {
      document.title = 'LetzMail — Mail & Drive';
    };
  }, [info]);

  const renderedText = useMemo(() => {
    if (textContent == null || !info) return null;
    const ext = fileExtension(info.name);
    if (ext === 'md' || ext === 'markdown') return renderMarkdown(textContent);
    if (ext === 'json') {
      try {
        return JSON.stringify(JSON.parse(textContent), null, 2);
      } catch {
        return textContent;
      }
    }
    return textContent;
  }, [textContent, info]);

  /* Guarded on the name actually being there: a password-protected link
   * arrives with `info` set but no file details, and fileExtension() calls
   * .trim() on what it is given - so testing truthiness of `info` alone
   * crashed the whole page into a blank screen. */
  const isMarkdown = info?.name ? ['md', 'markdown'].includes(fileExtension(info.name)) : false;

  return (
    <div className="share-page">
      <header className="share-topbar">
        <Link to="/" aria-label="LetzMail home">
          <Logo size={32} />
        </Link>
        <Link to="/login" className="share-topbar-link">
          Open LetzMail
          <ArrowRight size={15} />
        </Link>
      </header>

      <main className="share-main">
        {loading && (
          <div className="share-state">
            <Spinner size={26} />
            <p>Opening shared file…</p>
          </div>
        )}

        {/* Password-protected link: nothing about the file is revealed until
            the password is entered - not its name, not its size, not whether
            it exists beyond the link being live. */}
        {!loading && !error && needsPassword && (
          <div className="share-card share-password">
            <div className="share-error-icon">
              <ShieldCheck size={34} />
            </div>
            <h1>This link needs a password</h1>
            <p>Enter the password the person who shared this file gave you.</p>
            <form onSubmit={(event) => void unlock(event)} className="share-password-form">
              <input
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setUnlockError(null);
                }}
                placeholder="Password"
                aria-label="Share password"
                autoFocus
                disabled={unlocking}
                autoComplete="current-password"
              />
              <button type="submit" className="btn btn-primary" disabled={unlocking || !password}>
                {unlocking ? <Spinner size={16} /> : <ShieldCheck size={16} />}
                {unlocking ? 'Checking…' : 'Open file'}
              </button>
            </form>
            {unlockError && (
              <p className="share-password-error" role="alert">
                {unlockError}
              </p>
            )}
          </div>
        )}

        {!loading && error && (
          <div className="share-card share-error">
            <div className="share-error-icon">
              <FileQuestion size={34} />
            </div>
            <h1>This link isn&apos;t available</h1>
            <p>{error}</p>
            <Link to="/login" className="btn btn-primary">
              Go to LetzMail
            </Link>
          </div>
        )}

        {!loading && info && !needsPassword && (
          <article className="share-card">
            <header className="share-card-head">
              <div className="share-file-id">
                <FileGlyph
                  name={info.name}
                  mime={info.mime}
                  category={info.category}
                  size="lg"
                />
                <div className="share-file-text">
                  <h1>{info.name}</h1>
                  <p>
                    Shared by <strong>{info.ownerName}</strong>
                    <span className="dot-sep">·</span>
                    {formatBytes(info.size)}
                    <span className="dot-sep">·</span>
                    Updated {formatDateLong(info.updatedAt)}
                  </p>
                  {info.expiresAt && (
                    <p className="share-expiry-note">
                      <Clock size={13} />
                      This link expires {formatExpiresAt(info.expiresAt)}
                    </p>
                  )}
                </div>
              </div>
              <a href={downloadUrl} className="btn btn-primary share-download" download>
                <Download size={17} />
                Download
              </a>
            </header>

            <div className={`share-viewer share-viewer-${kind}`}>
              {kind === 'image' && (
                <img src={contentUrl} alt={info.name} className="share-image" />
              )}

              {kind === 'pdf' && (
                <iframe src={contentUrl} title={info.name} className="share-pdf" />
              )}

              {kind === 'video' && (
                <video src={contentUrl} controls className="share-video">
                  Your browser cannot play this video.
                </video>
              )}

              {kind === 'audio' && (
                <div className="share-audio-wrap">
                  <FileGlyph name={info.name} mime={info.mime} category={info.category} size="xl" />
                  <audio src={contentUrl} controls className="share-audio" />
                </div>
              )}

              {kind === 'text' && (
                <>
                  {textError && <p className="share-viewer-note">We couldn&apos;t load a preview. Try downloading the file instead.</p>}
                  {!textError && renderedText == null && (
                    <div className="share-viewer-loading">
                      <Spinner size={22} />
                    </div>
                  )}
                  {!textError && renderedText != null && (
                    isMarkdown ? (
                      <div
                        className="share-markdown markdown-body"
                        // renderMarkdown sanitises the HTML with DOMPurify.
                        dangerouslySetInnerHTML={{ __html: renderedText }}
                      />
                    ) : (
                      <pre className="share-pre">{renderedText}</pre>
                    )
                  )}
                </>
              )}

              {kind === 'none' && (
                <div className="share-unsupported">
                  <FileGlyph name={info.name} mime={info.mime} category={info.category} size="xl" />
                  <h2>No preview for this file type</h2>
                  <p>
                    {fileVisual(info.name, info.mime, 'file', info.category).label} files are best
                    viewed after downloading.
                  </p>
                  <a href={downloadUrl} className="btn btn-primary" download>
                    <Download size={17} />
                    Download {formatBytes(info.size)}
                  </a>
                </div>
              )}
            </div>
          </article>
        )}
      </main>

      <footer className="share-foot">
        <ShieldCheck size={14} />
        Shared with LetzMail Drive · Anyone with this link can view and download this file.
      </footer>
    </div>
  );
}
