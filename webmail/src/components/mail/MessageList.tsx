import type { CSSProperties } from 'react';
import {
  Archive,
  Check,
  CheckSquare,
  ChevronDown,
  CircleAlert,
  Clock,
  FilePenLine,
  Folder,
  FolderInput,
  Inbox,
  Mail,
  MailOpen,
  Menu as MenuIcon,
  Minus,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Star,
  StarOff,
  Trash2,
  X,
} from 'lucide-react';
import { Avatar } from '../Avatar';
import { EmptyState, Spinner } from '../Feedback';
import { Menu, type MenuEntry } from '../Menu';
import type { MailFolder, MessageSummary, User } from '../../lib/types';
import type { BulkAction, MailFilter } from './types';
import { FILTER_LABELS } from './types';
import {
  addressName,
  cx,
  formatListTime,
  recipientNames,
} from '../../lib/utils';

interface MessageListProps {
  folderKey: string;
  folderTitle: string;
  items: MessageSummary[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  refreshing: boolean;
  error: string | null;
  filter: MailFilter;
  onFilterChange: (filter: MailFilter) => void;
  search: string;
  onSearchChange: (value: string) => void;
  onOpenMenu: () => void;
  selectedIds: Set<number>;
  onToggleSelect: (id: number) => void;
  onToggleSelectAll: () => void;
  activeId: number | null;
  onOpen: (message: MessageSummary) => void;
  onStar: (message: MessageSummary) => void;
  onBulk: (action: BulkAction, folderId?: number) => void;
  onCancelScheduled?: (message: MessageSummary) => void;
  onEmptyTrash: () => void;
  onRetry: () => void;
  onCompose: () => void;
  folders: MailFolder[];
  currentFolderId: number | null;
  user: User;
}

const FILTER_ICONS: Record<MailFilter, typeof Mail> = {
  all: Mail,
  unread: MailOpen,
  starred: Star,
  attachments: Paperclip,
};

const FILTER_ORDER: MailFilter[] = ['all', 'unread', 'starred', 'attachments'];

function formatScheduledAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return time;
  return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

export function MessageList({
  folderKey,
  folderTitle,
  items,
  total,
  hasMore,
  loading,
  loadingMore,
  onLoadMore,
  refreshing,
  error,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  onOpenMenu,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  activeId,
  onOpen,
  onStar,
  onBulk,
  onCancelScheduled,
  onEmptyTrash,
  onRetry,
  onCompose,
  folders,
  currentFolderId,
  user,
}: MessageListProps) {
  const isTrash = folderKey === 'trash';
  const isDrafts = folderKey === 'drafts';
  const isArchive = folderKey === 'archive';
  const isOutgoing = folderKey === 'sent' || isDrafts;
  const selectable = !isDrafts;

  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const selectedCount = selectedItems.length;
  const allSelected = selectable && items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const someSelected = selectedCount > 0 && !allSelected;
  const anyUnread = selectedItems.some((item) => !item.isRead);
  const allStarred = selectedCount > 0 && selectedItems.every((item) => item.isStarred);

  const moveTargets = folders.filter(
    (folder) => folder.role !== 'drafts' && folder.role !== 'trash' && folder.id !== currentFolderId
  );
  const moveEntries: MenuEntry[] = moveTargets.length
    ? [
        { type: 'header', label: 'Move to folder' },
        ...moveTargets.map((folder) => ({
          label: folder.name,
          icon: <Folder size={15} />,
          onClick: () => onBulk('move', folder.id),
        })),
      ]
    : [{ type: 'header', label: 'No other folders available' }];

  const filterEntries: MenuEntry[] = FILTER_ORDER.map((value) => {
    const Icon = FILTER_ICONS[value];
    return {
      label: FILTER_LABELS[value],
      icon: filter === value ? <Check size={15} /> : <Icon size={15} />,
      onClick: () => onFilterChange(value),
    };
  });

  const trimmedSearch = search.trim();

  const renderEmpty = () => {
    if (error) {
      return (
        <EmptyState
          icon={<CircleAlert size={26} />}
          title="Couldn't load messages"
          description={error}
        >
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            <RefreshCw size={15} />
            Try again
          </button>
        </EmptyState>
      );
    }
    if (trimmedSearch) {
      return (
        <EmptyState
          icon={<Search size={26} />}
          title="No matches found"
          description={`Nothing in ${folderTitle} matches “${trimmedSearch}”. Try a different word or check the spelling.`}
        >
          <button type="button" className="btn btn-ghost" onClick={() => onSearchChange('')}>
            Clear search
          </button>
        </EmptyState>
      );
    }
    if (filter !== 'all') {
      const FilterIcon = FILTER_ICONS[filter];
      return (
        <EmptyState
          icon={<FilterIcon size={26} />}
          title={`No ${FILTER_LABELS[filter].toLowerCase()} messages here`}
          description={`There is nothing in ${folderTitle} that matches this filter right now.`}
        >
          <button type="button" className="btn btn-ghost" onClick={() => onFilterChange('all')}>
            Show all mail
          </button>
        </EmptyState>
      );
    }

    switch (folderKey) {
      case 'inbox':
        return (
          <EmptyState
            icon={<Inbox size={26} />}
            title="You're all caught up"
            description="New messages will land here. Start a conversation whenever you're ready."
          >
            <button type="button" className="btn btn-primary" onClick={onCompose}>
              <FilePenLine size={16} />
              Compose a message
            </button>
          </EmptyState>
        );
      case 'sent':
        return (
          <EmptyState
            icon={<Send size={26} />}
            title="Nothing sent yet"
            description="Messages you send are saved here so you always have a record."
          >
            <button type="button" className="btn btn-primary" onClick={onCompose}>
              <FilePenLine size={16} />
              Write a message
            </button>
          </EmptyState>
        );
      case 'drafts':
        return (
          <EmptyState
            icon={<FilePenLine size={26} />}
            title="No drafts"
            description="Unfinished messages are saved here automatically when you pause."
          />
        );
      case 'archive':
        return (
          <EmptyState
            icon={<Archive size={26} />}
            title="Nothing archived yet"
            description="Archive messages to clear your inbox without deleting them."
          />
        );
      case 'spam':
        return (
          <EmptyState
            icon={<ShieldAlert size={26} />}
            title="No spam — nice"
            description="Messages we think are junk will show up here. Move anything you trust back to Inbox."
          />
        );
      case 'starred':
        return (
          <EmptyState
            icon={<Star size={26} />}
            title="No starred messages"
            description="Star the messages you want to keep close at hand — they'll collect here."
          />
        );
      case 'trash':
        return (
          <EmptyState
            icon={<Trash2 size={26} />}
            title="Trash is empty"
            description="Messages you delete will wait here until you empty the trash."
          />
        );
      default:
        return (
          <EmptyState
            icon={<Folder size={26} />}
            title={`${folderTitle} is empty`}
            description="Move messages into this folder to keep things organized."
          />
        );
    }
  };

  return (
    <section className="mail-list" aria-label={`${folderTitle} messages`}>
      <header className="list-head">
        {selectedCount > 0 ? (
          <div className="bulk-bar">
            <button
              type="button"
              role="checkbox"
              aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
              aria-label={allSelected ? 'Clear selection' : 'Select all loaded messages'}
              className={cx('check-btn', allSelected && 'is-checked', someSelected && 'is-mixed')}
              onClick={onToggleSelectAll}
            >
              {allSelected ? <CheckSquare size={18} /> : someSelected ? <Minus size={18} /> : <Square size={18} />}
            </button>
            <span className="bulk-count">{selectedCount} selected</span>
            <div className="bulk-actions">
              {isTrash ? (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Restore to Inbox"
                    aria-label="Restore to Inbox"
                    onClick={() => onBulk('restore')}
                  >
                    <RotateCcw size={17} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-danger"
                    title="Delete forever"
                    aria-label="Delete forever"
                    onClick={() => onBulk('delete')}
                  >
                    <Trash2 size={17} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title={anyUnread ? 'Mark as read' : 'Mark as unread'}
                    aria-label={anyUnread ? 'Mark as read' : 'Mark as unread'}
                    onClick={() => onBulk(anyUnread ? 'read' : 'unread')}
                  >
                    {anyUnread ? <MailOpen size={17} /> : <Mail size={17} />}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title={allStarred ? 'Remove star' : 'Add star'}
                    aria-label={allStarred ? 'Remove star' : 'Add star'}
                    onClick={() => onBulk(allStarred ? 'unstar' : 'star')}
                  >
                    {allStarred ? <StarOff size={17} /> : <Star size={17} />}
                  </button>
                  {!isArchive && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="Archive"
                      aria-label="Archive"
                      onClick={() => onBulk('archive')}
                    >
                      <Archive size={17} />
                    </button>
                  )}
                  <Menu
                    align="end"
                    label="Move selected messages"
                    items={moveEntries}
                    trigger={({ open, toggle }) => (
                      <button
                        type="button"
                        className={cx('icon-btn', open && 'is-open')}
                        title="Move to folder"
                        aria-label="Move to folder"
                        onClick={toggle}
                      >
                        <FolderInput size={17} />
                      </button>
                    )}
                  />
                  <button
                    type="button"
                    className="icon-btn icon-btn-danger"
                    title="Move to Trash"
                    aria-label="Move to Trash"
                    onClick={() => onBulk('trash')}
                  >
                    <Trash2 size={17} />
                  </button>
                </>
              )}
              <button
                type="button"
                className="icon-btn"
                title="Clear selection"
                aria-label="Clear selection"
                onClick={onToggleSelectAll}
              >
                <X size={17} />
              </button>
            </div>
          </div>
        ) : (
          <div className="list-title-row">
            <button
              type="button"
              className="icon-btn mobile-only list-menu-btn"
              onClick={onOpenMenu}
              aria-label="Open folders"
            >
              <MenuIcon size={19} />
            </button>
            <h1 className="list-title">{folderTitle}</h1>
            <span className="list-count">
              {refreshing && !loading ? <Spinner size={13} className="inline-spinner" /> : null}
              {total}
            </span>
            <div className="list-title-actions">
              {isTrash && total > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm truncate-btn"
                  onClick={onEmptyTrash}
                  title="Permanently delete everything in Trash"
                >
                  <Trash2 size={14} />
                  <span>Empty</span>
                </button>
              )}
              <Menu
                align="end"
                label="Filter messages"
                items={filterEntries}
                trigger={({ open, toggle }) => (
                  <button
                    type="button"
                    className={cx('filter-btn', open && 'is-open', filter !== 'all' && 'is-active')}
                    onClick={toggle}
                    title="Filter messages"
                  >
                    <SlidersHorizontal size={15} />
                    <span>{FILTER_LABELS[filter]}</span>
                    <ChevronDown size={14} />
                  </button>
                )}
              />
            </div>
          </div>
        )}

        <div className="list-search-row">
          <div className="search-field">
            <Search size={16} />
            <input
              type="search"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={`Search ${folderTitle}`}
              aria-label={`Search ${folderTitle}`}
              spellCheck={false}
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="msg-scroll">
        {loading && items.length === 0 ? (
          <div className="msg-skeleton-list" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, index) => (
              <div className="msg-skeleton" key={index}>
                <span className="skeleton skeleton-avatar" />
                <div className="msg-skeleton-lines">
                  <span className="skeleton skeleton-line w-40" />
                  <span className="skeleton skeleton-line w-80" />
                  <span className="skeleton skeleton-line w-60" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          renderEmpty()
        ) : (
          <>
            <ul className={cx('msg-list', loading && 'is-refreshing')}>
              {items.map((message) => {
                const isSelected = selectedIds.has(message.id);
                const isActive = activeId === message.id;
                const person = isOutgoing ? message.to[0] : message.from;
                const avatarName = person?.name || '';
                const avatarEmail = person?.email || user.email;
                const avatarColor = avatarEmail === user.email ? user.avatarColor : undefined;
                const senderLabel = isOutgoing
                  ? message.to.length > 0
                    ? `To: ${recipientNames(message.to, user.email)}`
                    : 'No recipients'
                  : addressName(message.from);
                const time = formatListTime(isOutgoing ? message.updatedAt : message.createdAt);
                return (
                  <li
                    key={message.id}
                    className={cx(
                      'msg-row',
                      !message.isRead && !isOutgoing && 'is-unread',
                      isSelected && 'is-selected',
                      isActive && 'is-active'
                    )}
                  >
                    {selectable && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={isSelected ? 'Deselect message' : 'Select message'}
                        className={cx('check-btn row-check', isSelected && 'is-checked')}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleSelect(message.id);
                        }}
                      >
                        {isSelected ? <CheckSquare size={18} /> : <Square size={18} />}
                      </button>
                    )}
                    <button type="button" className="msg-main" onClick={() => onOpen(message)}>
                      <Avatar
                        name={avatarName}
                        email={avatarEmail}
                        color={avatarColor}
                        size={38}
                        className="msg-avatar"
                      />
                      <span className="msg-content">
                        <span className="msg-topline">
                          {!message.isRead && !isOutgoing && <span className="unread-dot" />}
                          <span className="msg-from">{senderLabel}</span>
                          <span className="msg-time">{time}</span>
                        </span>
                        <span className="msg-subject-line">
                          <span className="msg-subject">{message.subject || '(no subject)'}</span>
                          {message.isAutoReply && <span className="msg-inline-badge">Auto-reply</span>}
                          {message.hasAttachments && (
                            <Paperclip size={13} className="msg-clip" aria-label="Has attachments" />
                          )}
                        </span>
                        <span className="msg-preview">
                          {message.preview || 'No additional text'}
                        </span>
                        {(message.labels && message.labels.length > 0) || message.scheduledAt ? (
                          <span className="msg-extra-row">
                            {message.scheduledAt && (
                              <span className="msg-scheduled-badge">
                                <Clock size={12} />
                                Scheduled {formatScheduledAt(message.scheduledAt)}
                              </span>
                            )}
                            {message.labels?.map((label) => (
                              <span
                                key={label.id}
                                className="msg-label-chip"
                                style={{ '--label-color': label.color } as CSSProperties}
                              >
                                <span className="label-dot" style={{ background: label.color }} />
                                {label.name}
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    </button>
                    {isDrafts && message.scheduledAt && onCancelScheduled ? (
                      <button
                        type="button"
                        className="row-scheduled-cancel"
                        aria-label="Cancel scheduled send"
                        title="Cancel scheduled send"
                        onClick={(event) => {
                          event.stopPropagation();
                          onCancelScheduled(message);
                        }}
                      >
                        <X size={15} />
                      </button>
                    ) : !isDrafts ? (
                      <button
                        type="button"
                        className={cx('row-star', message.isStarred && 'is-starred')}
                        aria-label={message.isStarred ? 'Remove star' : 'Star message'}
                        title={message.isStarred ? 'Remove star' : 'Star message'}
                        aria-pressed={message.isStarred}
                        onClick={(event) => {
                          event.stopPropagation();
                          onStar(message);
                        }}
                      >
                        <Star size={17} fill={message.isStarred ? 'currentColor' : 'none'} />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <div className="list-foot">
              <span>
                Showing {items.length} of {total}
              </span>
              {hasMore && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={onLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore && <Spinner size={14} />}
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
