import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronRight,
  Clock,
  Cloud,
  Folder,
  HardDrive,
  Search,
  Square,
  SquareCheck,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { FileGlyph } from '../FileIcon';
import { EmptyState, Spinner } from '../Feedback';
import { apiGet } from '../../lib/api';
import { useDebouncedValue } from '../../lib/hooks';
import type { DriveItem, DriveListResponse } from '../../lib/types';
import { cx, formatBytes, formatShortDate } from '../../lib/utils';

interface DrivePickerModalProps {
  open: boolean;
  onClose: () => void;
  /** Drive item ids that are already attached in the composer. */
  attachedDriveIds: Set<number>;
  onAttach: (itemIds: number[]) => Promise<void>;
}

type PickerView = 'my' | 'recent';

export function DrivePickerModal({ open, onClose, attachedDriveIds, onAttach }: DrivePickerModalProps) {
  const [view, setView] = useState<PickerView>('my');
  const [folderId, setFolderId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 250);
  const [data, setData] = useState<DriveListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [attaching, setAttaching] = useState(false);

  // Reset whenever the picker is opened.
  useEffect(() => {
    if (!open) return;
    setView('my');
    setFolderId(null);
    setSearch('');
    setSelected(new Set());
    setError(null);
    setData(null);
    setAttaching(false);
  }, [open]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('view', view);
      if (view === 'my') {
        if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
        else if (folderId != null) params.set('parentId', String(folderId));
      }
      params.set('sort', 'name');
      const result = await apiGet<DriveListResponse>(`/drive/items?${params.toString()}`);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your Drive files.');
    } finally {
      setLoading(false);
    }
  }, [view, folderId, debouncedSearch]);

  useEffect(() => {
    if (!open) return;
    load();
  }, [open, load]);

  const searching = view === 'my' && debouncedSearch.trim().length > 0;

  const toggle = (id: number) => {
    if (attachedDriveIds.has(id)) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openFolder = (item: DriveItem) => {
    setView('my');
    setFolderId(item.id);
    setSearch('');
  };

  const goToRoot = () => {
    setFolderId(null);
    setSearch('');
  };

  const handleAttach = async () => {
    if (selected.size === 0 || attaching) return;
    setAttaching(true);
    try {
      await onAttach(Array.from(selected));
      onClose();
    } catch {
      setAttaching(false);
    }
  };

  const items = data?.items ?? [];
  const selectableFiles = useMemo(() => items.filter((item) => item.kind === 'file' && !attachedDriveIds.has(item.id)), [items, attachedDriveIds]);

  const allVisibleSelected =
    selectableFiles.length > 0 && selectableFiles.every((item) => selected.has(item.id));

  return (
    <Modal open={open} onClose={() => (!attaching ? onClose() : undefined)} size="lg" dismissible={!attaching} labelledBy="drive-picker-title">
      <div className="picker">
        <header className="picker-head">
          <div className="picker-title">
            <span className="picker-title-icon">
              <Cloud size={18} />
            </span>
            <div>
              <h2 id="drive-picker-title">Attach from LetzMail Drive</h2>
              <p>Pick files already stored in your Drive. Nothing is copied until you send.</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={attaching} aria-label="Close">
            <X size={19} />
          </button>
        </header>

        <div className="picker-toolbar">
          <div className="picker-tabs" role="tablist" aria-label="Drive location">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'my'}
              className={cx('picker-tab', view === 'my' && 'is-active')}
              onClick={() => {
                setView('my');
                setSearch('');
              }}
            >
              <HardDrive size={15} />
              My Drive
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'recent'}
              className={cx('picker-tab', view === 'recent' && 'is-active')}
              onClick={() => setView('recent')}
            >
              <Clock size={15} />
              Recent
            </button>
          </div>
          <div className="search-field picker-search">
            <Search size={15} />
            <input
              type="search"
              placeholder="Search files"
              aria-label="Search Drive files"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {search && (
              <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {view === 'my' && (
          <div className="picker-crumbs" aria-label="Folder path">
            <button type="button" className="crumb-btn" onClick={goToRoot}>
              My Drive
            </button>
            {!searching &&
              (data?.breadcrumbs ?? []).map((crumb) => (
                <span key={crumb.id} className="crumb-wrap">
                  <ChevronRight size={14} />
                  <button
                    type="button"
                    className="crumb-btn"
                    onClick={() => {
                      setFolderId(crumb.id);
                      setSearch('');
                    }}
                  >
                    {crumb.name}
                  </button>
                </span>
              ))}
            {searching && (
              <span className="crumb-wrap">
                <ChevronRight size={14} />
                <span className="crumb-current">Search results</span>
              </span>
            )}
            {selectableFiles.length > 0 && (
              <button
                type="button"
                className="picker-select-all"
                onClick={() => {
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (allVisibleSelected) {
                      for (const item of selectableFiles) next.delete(item.id);
                    } else {
                      for (const item of selectableFiles) next.add(item.id);
                    }
                    return next;
                  });
                }}
              >
                {allVisibleSelected ? 'Clear visible' : `Select all (${selectableFiles.length})`}
              </button>
            )}
          </div>
        )}

        <div className="picker-body">
          {loading && !data && (
            <div className="picker-loading">
              <Spinner size={24} />
              <span>Loading your files…</span>
            </div>
          )}

          {error && !loading && (
            <EmptyState icon={<Cloud size={24} />} title="Couldn't load Drive" description={error}>
              <button type="button" className="btn btn-primary btn-sm" onClick={load}>
                Try again
              </button>
            </EmptyState>
          )}

          {!error && data && items.length === 0 && !loading && (
            <EmptyState
              icon={searching ? <Search size={24} /> : <Folder size={24} />}
              title={searching ? 'No matching files' : 'Nothing here yet'}
              description={
                searching
                  ? `No files match “${search.trim()}”.`
                  : 'Upload files in Drive first, then attach them to any email in one click.'
              }
            />
          )}

          {!error && items.length > 0 && (
            <ul className={cx('picker-list', loading && 'is-refreshing')}>
              {items.map((item) => {
                const isFolder = item.kind === 'folder';
                const already = attachedDriveIds.has(item.id);
                const isSelected = selected.has(item.id);
                return (
                  <li key={item.id}>
                    <div
                      className={cx(
                        'picker-row',
                        isFolder && 'is-folder',
                        isSelected && 'is-selected',
                        already && 'is-attached',
                        loading && 'is-loading'
                      )}
                      role={isFolder ? 'button' : 'checkbox'}
                      aria-checked={isFolder ? undefined : isSelected}
                      aria-disabled={already || undefined}
                      tabIndex={0}
                      onClick={() => {
                        if (!loading && !isFolder) toggle(item.id);
                      }}
                      onDoubleClick={() => {
                        if (!loading && isFolder) openFolder(item);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          if (loading) return;
                          if (isFolder) openFolder(item);
                          else toggle(item.id);
                        }
                      }}
                    >
                      {isFolder ? (
                        <span className="picker-folder-icon">
                          <Folder size={20} />
                        </span>
                      ) : (
                        <span className={cx('picker-check', isSelected && 'is-checked')} aria-hidden="true">
                          {already ? <Check size={15} /> : isSelected ? <SquareCheck size={18} /> : <Square size={18} />}
                        </span>
                      )}
                      {isFolder ? (
                        <span className="picker-folder-glyph">
                          <FileGlyph name={item.name} kind="folder" size="sm" />
                        </span>
                      ) : (
                        <FileGlyph
                          name={item.name}
                          mime={item.mime}
                          category={item.category}
                          size="sm"
                        />
                      )}
                      <span className="picker-name">{item.name}</span>
                      {already && <span className="picker-attached-tag">Attached</span>}
                      {item.shared && <span className="tag tag-cobalt">Shared</span>}
                      {!isFolder && <span className="picker-size">{formatBytes(item.size)}</span>}
                      <span className="picker-date">{formatShortDate(item.updatedAt)}</span>
                      {isFolder && <ChevronRight size={16} className="picker-chevron" />}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <footer className="picker-foot">
          <span className="picker-count">
            {selected.size === 0
              ? 'Select files to attach'
              : `${selected.size} ${selected.size === 1 ? 'file' : 'files'} selected`}
          </span>
          <div className="picker-foot-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={attaching}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleAttach}
              disabled={selected.size === 0 || attaching}
            >
              {attaching ? <Spinner size={15} /> : <Cloud size={16} />}
              {attaching
                ? 'Attaching…'
                : `Attach ${selected.size > 0 ? selected.size : ''} ${selected.size === 1 ? 'file' : 'files'}`.replace(/\s+/g, ' ')}
            </button>
          </div>
        </footer>
      </div>
    </Modal>
  );
}
