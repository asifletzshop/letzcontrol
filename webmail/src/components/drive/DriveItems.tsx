import {
  CheckSquare,
  Link2,
  MoreHorizontal,
  Square,
  Star,
} from 'lucide-react';
import { FileGlyph, fileVisual } from '../FileIcon';
import { Menu, type MenuEntry } from '../Menu';
import type { DriveItem } from '../../lib/types';
import { cx, formatBytes, formatShortDate } from '../../lib/utils';

interface DriveItemsProps {
  items: DriveItem[];
  layout: 'grid' | 'list';
  selectedIds: Set<number>;
  showStar?: boolean;
  onToggleSelect: (id: number) => void;
  onToggleSelectAll: () => void;
  onOpen: (item: DriveItem) => void;
  onToggleStar: (item: DriveItem) => void;
  menuItemsFor: (item: DriveItem) => MenuEntry[];
}

function metaFor(item: DriveItem): string {
  const date = formatShortDate(item.updatedAt);
  if (item.kind === 'folder') return `Folder · ${date}`;
  return `${formatBytes(item.size)} · ${date}`;
}

export function DriveItems({
  items,
  layout,
  selectedIds,
  showStar = true,
  onToggleSelect,
  onToggleSelectAll,
  onOpen,
  onToggleStar,
  menuItemsFor,
}: DriveItemsProps) {
  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const someSelected = !allSelected && items.some((item) => selectedIds.has(item.id));

  if (layout === 'grid') {
    return (
      <div className="drive-grid" aria-label="Files and folders">
        {items.map((item) => {
          const visual = fileVisual(item.name, item.mime, item.kind, item.category);
          const Icon = visual.Icon;
          const isSelected = selectedIds.has(item.id);
          return (
            <article key={item.id} className={cx('drive-card', isSelected && 'is-selected')}>
              <button
                type="button"
                className="card-main"
                onClick={() => onOpen(item)}
                aria-label={
                  item.kind === 'folder' ? `Open folder ${item.name}` : `Preview ${item.name}`
                }
              >
                <span className={cx('card-thumb', `tone-${visual.tone}`)}>
                  <Icon size={46} strokeWidth={1.55} className="card-glyph" />
                  <span className="card-ext">{visual.label}</span>
                  {item.shared && (
                    <span className="card-shared">
                      <Link2 size={11} />
                      Shared
                    </span>
                  )}
                </span>
                <span className="card-info">
                  <span className="card-name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="card-meta">
                    {item.kind === 'folder' ? 'Folder' : formatBytes(item.size)}
                    <span className="dot-sep">·</span>
                    {formatShortDate(item.updatedAt)}
                  </span>
                  {item.matchSnippet && (
                    <span className="card-snippet" title={item.matchSnippet}>
                      {item.matchSnippet}
                    </span>
                  )}
                </span>
              </button>

              <button
                type="button"
                role="checkbox"
                aria-checked={isSelected}
                aria-label={isSelected ? `Deselect ${item.name}` : `Select ${item.name}`}
                className={cx('card-check', isSelected && 'is-checked')}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleSelect(item.id);
                }}
              >
                {isSelected ? <CheckSquare size={19} /> : <Square size={19} />}
              </button>

              {showStar && (
                <button
                  type="button"
                  className={cx('card-star', item.starred && 'is-starred')}
                  aria-label={item.starred ? `Remove star from ${item.name}` : `Star ${item.name}`}
                  aria-pressed={item.starred}
                  title={item.starred ? 'Remove star' : 'Star'}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleStar(item);
                  }}
                >
                  <Star size={17} fill={item.starred ? 'currentColor' : 'none'} />
                </button>
              )}

              <div className="card-more">
                <Menu
                  align="end"
                  width={214}
                  label={`Actions for ${item.name}`}
                  items={menuItemsFor(item)}
                  trigger={({ open, toggle }) => (
                    <button
                      type="button"
                      className={cx('icon-btn icon-btn-sm card-more-btn', open && 'is-open')}
                      onClick={toggle}
                      aria-label={`More actions for ${item.name}`}
                      aria-haspopup="menu"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  )}
                />
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  return (
    <div className="drive-list" role="table" aria-label="Files and folders">
      <div className="drive-list-head" role="row">
        <span className="col-check">
          <button
            type="button"
            role="checkbox"
            aria-checked={allSelected ? true : someSelected ? 'mixed' : false}
            aria-label={allSelected ? 'Clear selection' : 'Select all items'}
            className={cx('check-btn', allSelected && 'is-checked')}
            onClick={onToggleSelectAll}
          >
            {allSelected ? <CheckSquare size={17} /> : <Square size={17} />}
          </button>
        </span>
        <span className="col-name" role="columnheader">
          Name
        </span>
        <span className="col-size" role="columnheader">
          Size
        </span>
        <span className="col-date" role="columnheader">
          Modified
        </span>
        <span className="col-actions" role="columnheader">
          <span className="sr-only">Actions</span>
        </span>
      </div>
      <ul className="drive-rows">
        {items.map((item) => {
          const isSelected = selectedIds.has(item.id);
          return (
            <li key={item.id} className={cx('drive-row', isSelected && 'is-selected')} role="row">
              <span className="col-check">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isSelected}
                  aria-label={isSelected ? `Deselect ${item.name}` : `Select ${item.name}`}
                  className={cx('check-btn', isSelected && 'is-checked')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleSelect(item.id);
                  }}
                >
                  {isSelected ? <CheckSquare size={17} /> : <Square size={17} />}
                </button>
              </span>
              <button type="button" className="row-main" onClick={() => onOpen(item)}>
                <FileGlyph
                  name={item.name}
                  mime={item.mime}
                  kind={item.kind}
                  category={item.category}
                  size="md"
                />
                <span className="row-text">
                  <span className="row-name-line">
                    <span className="row-name" title={item.name}>
                      {item.name}
                    </span>
                    {item.shared && (
                      <span className="row-shared">
                        <Link2 size={12} />
                        Shared
                      </span>
                    )}
                  </span>
                  {item.matchSnippet && (
                    <span className="row-snippet" title={item.matchSnippet}>
                      {item.matchSnippet}
                    </span>
                  )}
                </span>
              </button>
              <span className="col-size">{item.kind === 'folder' ? '—' : formatBytes(item.size)}</span>
              <span className="col-date">{formatShortDate(item.updatedAt)}</span>
              <span className="col-actions">
                {showStar && (
                  <button
                    type="button"
                    className={cx('icon-btn icon-btn-sm row-star', item.starred && 'is-starred')}
                    aria-label={item.starred ? `Remove star from ${item.name}` : `Star ${item.name}`}
                    aria-pressed={item.starred}
                    title={item.starred ? 'Remove star' : 'Star'}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleStar(item);
                    }}
                  >
                    <Star size={16} fill={item.starred ? 'currentColor' : 'none'} />
                  </button>
                )}
                <Menu
                  align="end"
                  width={214}
                  label={`Actions for ${item.name}`}
                  items={menuItemsFor(item)}
                  trigger={({ open, toggle }) => (
                    <button
                      type="button"
                      className={cx('icon-btn icon-btn-sm row-more', open && 'is-open')}
                      onClick={toggle}
                      aria-label={`More actions for ${item.name}`}
                      aria-haspopup="menu"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  )}
                />
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
