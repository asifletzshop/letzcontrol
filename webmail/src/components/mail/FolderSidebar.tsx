import { Link } from 'react-router-dom';
import {
  Archive,
  Cloud,
  FilePenLine,
  Folder,
  Inbox,
  Plus,
  Send,
  Server,
  Settings,
  ShieldAlert,
  Star,
  Tag,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import type { Label, MailFolder, MailMode, StorageSummary, User } from '../../lib/types';
import { cx, formatBytes, formatPercent } from '../../lib/utils';

interface FolderSidebarProps {
  folders: MailFolder[];
  labels: Label[];
  starredCount: number;
  activeKey: string;
  onSelect: (key: string) => void;
  onCompose: () => void;
  onNewFolder: () => void;
  onDeleteFolder: (folder: MailFolder) => void;
  onOpenLabels: () => void;
  onOpenSettings: () => void;
  onOpenAccounts: () => void;
  onOpenContacts: () => void;
  storage: StorageSummary | null;
  user: User;
  open: boolean;
  onClose: () => void;
  mailMode: MailMode;
}

const SYSTEM_ORDER = ['inbox', 'sent', 'drafts', 'archive'] as const;
const SECONDARY_ORDER = ['spam', 'trash'] as const;

function iconForRole(role: MailFolder['role']) {
  switch (role) {
    case 'inbox':
      return Inbox;
    case 'sent':
      return Send;
    case 'drafts':
      return FilePenLine;
    case 'archive':
      return Archive;
    case 'spam':
      return ShieldAlert;
    case 'trash':
      return Trash2;
    default:
      return Folder;
  }
}

function FolderButton({
  icon: Icon,
  name,
  active,
  badge,
  badgeTone = 'muted',
  onClick,
  onDelete,
  title,
}: {
  icon: typeof Inbox;
  name: string;
  active: boolean;
  badge?: number | null;
  badgeTone?: 'muted' | 'accent';
  onClick: () => void;
  onDelete?: () => void;
  title?: string;
}) {
  return (
    <li className={cx('folder-item', active && 'is-active')}>
      <button
        type="button"
        className="folder-btn"
        onClick={onClick}
        aria-current={active ? 'page' : undefined}
        title={title || name}
      >
        <Icon size={18} className="folder-icon" />
        <span className="folder-name">{name}</span>
        {badge != null && badge > 0 && (
          <span className={cx('folder-badge', `badge-${badgeTone}`)}>{badge > 999 ? '999+' : badge}</span>
        )}
      </button>
      {onDelete && (
        <button
          type="button"
          className="folder-delete"
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          title={`Delete folder "${name}"`}
          aria-label={`Delete folder ${name}`}
        >
          <X size={14} />
        </button>
      )}
    </li>
  );
}

export function FolderSidebar({
  folders,
  labels,
  starredCount,
  activeKey,
  onSelect,
  onCompose,
  onNewFolder,
  onDeleteFolder,
  onOpenLabels,
  onOpenSettings,
  onOpenAccounts,
  onOpenContacts,
  storage,
  open,
  onClose,
  mailMode,
}: FolderSidebarProps) {
  const byRole = new Map<string, MailFolder>();
  const custom: MailFolder[] = [];
  for (const folder of folders) {
    if (folder.role === 'custom') custom.push(folder);
    else byRole.set(folder.role, folder);
  }

  const select = (key: string) => {
    onSelect(key);
    onClose();
  };

  const openTool = (fn: () => void) => {
    fn();
    onClose();
  };

  const badgeFor = (folder: MailFolder): { badge?: number | null; tone?: 'muted' | 'accent' } => {
    if (folder.role === 'inbox') {
      return folder.unread > 0 ? { badge: folder.unread, tone: 'accent' } : {};
    }
    if (folder.role === 'drafts') return { badge: folder.total || null };
    if (folder.role === 'spam' || folder.role === 'custom') {
      if (folder.unread > 0) return { badge: folder.unread, tone: 'accent' };
      return { badge: folder.total || null };
    }
    return { badge: folder.total || null };
  };

  const usedPct = storage ? Math.min(100, (storage.used / storage.quota) * 100) : 0;

  return (
    <aside className={cx('mail-sidebar', open && 'is-open')} aria-label="Mail folders">
      <div className="sidebar-head">
        <span className="sidebar-brand">Mail</span>
        <button type="button" className="sidebar-close" onClick={onClose} aria-label="Close folders">
          <X size={18} />
        </button>
      </div>

      <button type="button" className="compose-btn" onClick={onCompose}>
        <FilePenLine size={18} />
        Compose
      </button>

      <nav className="folder-nav" aria-label="Folders">
        <ul className="folder-list">
          {SYSTEM_ORDER.map((role) => {
            const folder = byRole.get(role);
            if (!folder) return null;
            const { badge, tone } = badgeFor(folder);
            return (
              <FolderButton
                key={folder.key}
                icon={iconForRole(folder.role)}
                name={role === 'inbox' ? 'Inbox' : folder.name}
                active={activeKey === folder.key}
                badge={badge}
                badgeTone={tone}
                onClick={() => select(folder.key)}
              />
            );
          })}
          <FolderButton
            icon={Star}
            name="Starred"
            active={activeKey === 'starred'}
            badge={starredCount || null}
            onClick={() => select('starred')}
          />
        </ul>

        <div className="folder-divider" />

        <ul className="folder-list">
          {SECONDARY_ORDER.map((role) => {
            const folder = byRole.get(role);
            if (!folder) return null;
            const { badge, tone } = badgeFor(folder);
            return (
              <FolderButton
                key={folder.key}
                icon={iconForRole(folder.role)}
                name={folder.name}
                active={activeKey === folder.key}
                badge={badge}
                badgeTone={tone}
                onClick={() => select(folder.key)}
              />
            );
          })}
        </ul>

        <div className="folder-section-head">
          <span>My folders</span>
          <button
            type="button"
            className="folder-add"
            onClick={onNewFolder}
            title="Create a new folder"
            aria-label="Create a new folder"
          >
            <Plus size={16} />
          </button>
        </div>
        <ul className="folder-list">
          {custom.length === 0 && (
            <li className="folder-empty-hint">No custom folders yet. Create one to sort your mail.</li>
          )}
          {custom.map((folder) => {
            const { badge, tone } = badgeFor(folder);
            return (
              <FolderButton
                key={folder.key}
                icon={Folder}
                name={folder.name}
                active={activeKey === folder.key}
                badge={badge}
                badgeTone={tone}
                onClick={() => select(folder.key)}
                onDelete={() => onDeleteFolder(folder)}
              />
            );
          })}
        </ul>

        <div className="folder-section-head">
          <span>Labels</span>
          <button
            type="button"
            className="folder-add"
            onClick={() => openTool(onOpenLabels)}
            title="Manage labels"
            aria-label="Manage labels"
          >
            <Plus size={16} />
          </button>
        </div>
        <ul className="folder-list label-folder-list">
          {labels.length === 0 && (
            <li className="folder-empty-hint">No labels yet. Add one to group messages across folders.</li>
          )}
          {labels.map((label) => {
            const key = `label:${label.id}`;
            const active = activeKey === key;
            return (
              <li key={label.id} className={cx('folder-item', 'label-folder-item', active && 'is-active')}>
                <button
                  type="button"
                  className="folder-btn"
                  onClick={() => select(key)}
                  aria-current={active ? 'page' : undefined}
                  title={`Show messages labelled ${label.name}`}
                >
                  <span className="label-dot" style={{ background: label.color }} aria-hidden="true" />
                  <span className="folder-name">{label.name}</span>
                  {(label.messageCount ?? 0) > 0 && (
                    <span className="folder-badge badge-muted">{label.messageCount}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>

        <div className="folder-divider" />

        <ul className="folder-list sidebar-tools" aria-label="Mail tools">
          <li>
            <button type="button" className="sidebar-tool-btn" onClick={() => openTool(onOpenSettings)}>
              <Settings size={16} />
              <span>Mail settings</span>
            </button>
          </li>
          <li>
            <button type="button" className="sidebar-tool-btn" onClick={() => openTool(onOpenAccounts)}>
              <Server size={16} />
              <span>Mailboxes</span>
            </button>
          </li>
          <li>
            <button type="button" className="sidebar-tool-btn" onClick={() => openTool(onOpenLabels)}>
              <Tag size={16} />
              <span>Labels</span>
            </button>
          </li>
          <li>
            <button type="button" className="sidebar-tool-btn" onClick={() => openTool(onOpenContacts)}>
              <UserRound size={16} />
              <span>Contacts</span>
            </button>
          </li>
        </ul>
      </nav>

      <div className="sidebar-foot">
        {storage && (
          <div className="sidebar-storage">
            <div className="sidebar-storage-head">
              <span className="sidebar-storage-title">
                <Cloud size={15} />
                LetzMail Drive
              </span>
              <span className="sidebar-storage-pct">{formatPercent(usedPct)}</span>
            </div>
            <div
              className="meter"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(usedPct)}
              aria-label="Drive storage used"
            >
              <span style={{ width: `${Math.max(usedPct, 1.5)}%` }} />
            </div>
            <p>
              {formatBytes(storage.used)} of {formatBytes(storage.quota)} used
            </p>
            <Link to="/drive" className="sidebar-storage-link">
              Open Drive
            </Link>
          </div>
        )}
        <p className="sidebar-mode">
          <span className={cx('mode-dot', mailMode === 'smtp' && 'is-live')} />
          {mailMode === 'smtp' ? 'SMTP mail transport' : 'Demo mode · external mail is simulated'}
        </p>
      </div>
    </aside>
  );
}
