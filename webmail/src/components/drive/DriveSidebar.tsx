import { useMemo } from 'react';
import {
  ChevronRight,
  Clock,
  Folder,
  HardDrive,
  Share2,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { DriveFolder, DriveView, StorageSummary } from '../../lib/types';
import { cx, formatBytes, formatPercent } from '../../lib/utils';

interface DriveSidebarProps {
  view: DriveView;
  folderId: number | null;
  folders: DriveFolder[];
  storage: StorageSummary | null;
  open: boolean;
  onClose: () => void;
  onSelectView: (view: DriveView) => void;
  onOpenFolder: (id: number) => void;
  onManageStorage: () => void;
}

const MAIN_NAV: { view: DriveView; label: string; icon: typeof HardDrive }[] = [
  { view: 'my', label: 'My Drive', icon: HardDrive },
  { view: 'recent', label: 'Recent', icon: Clock },
  { view: 'starred', label: 'Starred', icon: Star },
  { view: 'shared', label: 'Shared', icon: Users },
];

function FolderTree({
  parentId,
  depth,
  childrenMap,
  activeFolderId,
  view,
  onOpenFolder,
}: {
  parentId: number | null;
  depth: number;
  childrenMap: Map<number | null, DriveFolder[]>;
  activeFolderId: number | null;
  view: DriveView;
  onOpenFolder: (id: number) => void;
}) {
  const nodes = childrenMap.get(parentId) ?? [];
  if (nodes.length === 0) return null;
  return (
    <ul className="drive-folder-list">
      {nodes.map((folder) => {
        const hasChildren = (childrenMap.get(folder.id) ?? []).length > 0;
        const active = view === 'my' && activeFolderId === folder.id;
        return (
          <li key={folder.id}>
            <button
              type="button"
              className={cx('drive-folder-row', active && 'is-active')}
              style={{ paddingLeft: 10 + depth * 16 }}
              onClick={() => onOpenFolder(folder.id)}
              aria-current={active ? 'page' : undefined}
              title={folder.name}
            >
              {hasChildren ? <ChevronRight size={13} className="drive-folder-chevron" /> : <span className="drive-folder-chevron-spacer" />}
              <Folder size={16} className="drive-folder-icon" />
              <span className="drive-folder-name">{folder.name}</span>
            </button>
            {hasChildren && (
              <FolderTree
                parentId={folder.id}
                depth={depth + 1}
                childrenMap={childrenMap}
                activeFolderId={activeFolderId}
                view={view}
                onOpenFolder={onOpenFolder}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function DriveSidebar({
  view,
  folderId,
  folders,
  storage,
  open,
  onClose,
  onSelectView,
  onOpenFolder,
  onManageStorage,
}: DriveSidebarProps) {
  const childrenMap = useMemo(() => {
    const map = new Map<number | null, DriveFolder[]>();
    for (const folder of folders) {
      const key = folder.parentId ?? null;
      const list = map.get(key) ?? [];
      list.push(folder);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    }
    return map;
  }, [folders]);

  const usedPct = storage ? Math.min(100, (storage.used / storage.quota) * 100) : 0;

  const handleView = (next: DriveView) => {
    onSelectView(next);
  };

  return (
    <aside className={cx('drive-sidebar', open && 'is-open')} aria-label="Drive navigation">
      <div className="drive-side-head">
        <span className="drive-side-title">LetzMail Drive</span>
        <button type="button" className="icon-btn mobile-only" onClick={onClose} aria-label="Close navigation">
          <X size={18} />
        </button>
      </div>

      <nav className="drive-nav" aria-label="Drive views">
        {MAIN_NAV.map((entry) => {
          const Icon = entry.icon;
          const active = view === entry.view;
          return (
            <button
              key={entry.view}
              type="button"
              className={cx('drive-nav-item', active && 'is-active')}
              onClick={() => handleView(entry.view)}
              aria-current={active ? 'page' : undefined}
            >
              <Icon size={18} />
              <span>{entry.label}</span>
            </button>
          );
        })}
        <div className="drive-nav-divider" />
        <button
          type="button"
          className={cx('drive-nav-item', view === 'trash' && 'is-active')}
          onClick={() => handleView('trash')}
          aria-current={view === 'trash' ? 'page' : undefined}
        >
          <Trash2 size={18} />
          <span>Trash</span>
        </button>
      </nav>

      <div className="drive-folders">
        <div className="drive-folders-head">
          <span>Folders</span>
          <Share2 size={13} className="drive-folders-deco" aria-hidden="true" />
        </div>
        {folders.length === 0 ? (
          <p className="drive-folders-empty">Folders you create will appear here for quick access.</p>
        ) : (
          <FolderTree
            parentId={null}
            depth={0}
            childrenMap={childrenMap}
            activeFolderId={folderId}
            view={view}
            onOpenFolder={onOpenFolder}
          />
        )}
      </div>

      <div className="drive-storage-card">
        <div className="drive-storage-top">
          <span className="drive-storage-title">
            <HardDrive size={15} />
            Storage
          </span>
          <span className="drive-storage-pct">{storage ? formatPercent(usedPct) : '—'}</span>
        </div>
        <div
          className="meter"
          role="progressbar"
          aria-label="Storage used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(usedPct)}
        >
          <span style={{ width: `${Math.max(usedPct, storage && storage.used > 0 ? 1.5 : 0)}%` }} />
        </div>
        <p className="drive-storage-text">
          {storage
            ? `${formatBytes(storage.used)} of ${formatBytes(storage.quota)} used`
            : 'Loading storage…'}
        </p>
        <button type="button" className="btn btn-ghost btn-sm drive-storage-btn" onClick={onManageStorage}>
          Manage storage
        </button>
      </div>
    </aside>
  );
}
