import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AtSign,
  FileText,
  Folder,
  HardDrive,
  Mail,
  Search,
  Tag,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Modal } from './Modal';
import { Spinner } from './Feedback';
import { apiGet } from '../lib/api';
import type { GlobalSearchResponse } from '../lib/types';
import { useDebouncedValue } from '../lib/hooks';
import { formatShortDate } from '../lib/utils';

interface GlobalSearchProps {
  open: boolean;
  onClose: () => void;
}

type ResultRow =
  | { kind: 'mail'; id: string; title: string; sub: string; meta: string; icon: LucideIcon; onClick: () => void }
  | { kind: 'drive'; id: string; title: string; sub: string; meta: string; icon: LucideIcon; onClick: () => void }
  | { kind: 'contact'; id: string; title: string; sub: string; meta: string; icon: LucideIcon; onClick: () => void }
  | { kind: 'label'; id: string; title: string; sub: string; meta: string; icon: LucideIcon; onClick: () => void };

const EMPTY: GlobalSearchResponse = { query: '', mail: [], drive: [], contacts: [], labels: [] };

export function GlobalSearch({ open, onClose }: GlobalSearchProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query.trim(), 220);
  const [data, setData] = useState<GlobalSearchResponse>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setData(EMPTY);
    setError(null);
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!debounced) {
      setData(EMPTY);
      setLoading(false);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    apiGet<GlobalSearchResponse>(`/search?q=${encodeURIComponent(debounced)}`)
      .then((result) => {
        if (!alive) return;
        setData(result);
        setActiveIndex(0);
      })
      .catch((err: Error) => {
        if (alive) setError(err.message || 'Search failed.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [debounced, open]);

  const go = (path: string) => {
    onClose();
    navigate(path);
  };

  const rows = useMemo<ResultRow[]>(() => {
    const out: ResultRow[] = [];
    for (const item of data.mail) {
      out.push({
        kind: 'mail',
        id: `mail-${item.id}`,
        title: item.subject || '(no subject)',
        sub: `${item.from.name || item.from.email} · ${item.preview || 'No preview'}`,
        meta: item.folderName,
        icon: Mail,
        onClick: () => go(`/mail?open=${item.id}`),
      });
    }
    for (const item of data.drive) {
      out.push({
        kind: 'drive',
        id: `drive-${item.id}`,
        title: item.name,
        sub:
          item.matchSnippet ||
          (item.kind === 'folder' ? 'Folder' : item.mime || 'File') +
            ' · ' +
            formatShortDate(item.updatedAt),
        meta: item.kind === 'folder' ? 'Folder' : 'File',
        icon: item.kind === 'folder' ? Folder : FileText,
        onClick: () => go(`/drive?open=${item.id}`),
      });
    }
    for (const item of data.contacts) {
      out.push({
        kind: 'contact',
        id: `contact-${item.id}`,
        title: item.name || item.email,
        sub: item.email,
        meta: 'Contact',
        icon: AtSign,
        onClick: () => go(`/mail?composeTo=${encodeURIComponent(item.email)}`),
      });
    }
    for (const item of data.labels) {
      out.push({
        kind: 'label',
        id: `label-${item.id}`,
        title: item.name,
        sub: 'Filter mail by label',
        meta: 'Label',
        icon: Tag,
        onClick: () => go(`/mail?folder=label:${item.id}`),
      });
    }
    return out;
  }, [data]);

  useEffect(() => {
    if (activeIndex >= rows.length) setActiveIndex(0);
  }, [activeIndex, rows.length]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (rows.length ? (index + 1) % rows.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (rows.length ? (index - 1 + rows.length) % rows.length : 0));
    } else if (event.key === 'Enter') {
      const target = rows[activeIndex];
      if (target) {
        event.preventDefault();
        target.onClick();
      }
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      className="global-search-panel"
      labelledBy="global-search-title"
      backdropClassName="global-search-backdrop"
    >
      <div className="global-search" onKeyDown={handleKeyDown}>
        <div className="global-search-head">
          <Search size={19} className="global-search-icon" aria-hidden="true" />
          <h2 id="global-search-title" className="sr-only">
            Search everything
          </h2>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search mail, Drive files and contents, contacts, labels…"
            aria-label="Search everything"
            autoComplete="off"
            spellCheck={false}
          />
          {loading && <Spinner size={16} />}
          <button type="button" className="global-search-close" onClick={onClose} aria-label="Close search">
            <X size={17} />
          </button>
        </div>

        <div className="global-search-body">
          {!query.trim() && (
            <div className="global-search-hint">
              <div className="global-search-hint-row">
                <Search size={15} />
                <span>Search across Mail, LetzMail Drive (including inside text files), contacts and labels.</span>
              </div>
              <div className="global-search-chips">
                <span>
                  <kbd>↑</kbd>
                  <kbd>↓</kbd> to move
                </span>
                <span>
                  <kbd>Enter</kbd> to open
                </span>
                <span>
                  <kbd>Esc</kbd> to close
                </span>
              </div>
            </div>
          )}

          {query.trim() && error && <div className="global-search-error">{error}</div>}

          {query.trim() && !error && !loading && rows.length === 0 && (
            <div className="global-search-empty">
              <p>No results for “{query.trim()}”.</p>
              <span>Try a different word, or a file name or phrase inside a document.</span>
            </div>
          )}

          {rows.length > 0 && (
            <ul className="global-search-results" role="listbox" aria-label="Search results">
              {rows.map((row, index) => {
                const Icon = row.kind === 'drive' && row.meta === 'Folder' ? Folder : row.icon;
                return (
                  <li key={row.id} role="option" aria-selected={index === activeIndex}>
                    <button
                      type="button"
                      className={`global-search-row${index === activeIndex ? ' is-active' : ''}`}
                      onClick={row.onClick}
                      onMouseEnter={() => setActiveIndex(index)}
                    >
                      <span className={`global-search-glyph glyph-${row.kind}`}>
                        <Icon size={17} />
                      </span>
                      <span className="global-search-text">
                        <span className="global-search-title">{row.title}</span>
                        <span className="global-search-sub">{row.sub}</span>
                      </span>
                      <span className="global-search-meta">{row.meta}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {loading && rows.length === 0 && query.trim() && (
            <div className="global-search-loading">
              <Spinner size={18} />
              <span>Searching…</span>
            </div>
          )}
        </div>

        <footer className="global-search-foot">
          <span>
            <HardDrive size={13} /> Drive results include text inside files
          </span>
          <span>
            <kbd>Ctrl</kbd> <kbd>K</kbd>
          </span>
        </footer>
      </div>
    </Modal>
  );
}
