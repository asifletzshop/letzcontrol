import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Folder, FolderInput, HardDrive, X } from 'lucide-react';
import { Modal } from '../Modal';
import { Spinner } from '../Feedback';
import type { DriveFolder, DriveItem } from '../../lib/types';
import { cx } from '../../lib/utils';

interface MoveModalProps {
  open: boolean;
  items: DriveItem[];
  folders: DriveFolder[];
  onClose: () => void;
  /** Resolves true when the move succeeded. */
  onMove: (parentId: number | null) => Promise<boolean>;
}

interface FolderNode {
  folder: DriveFolder;
  children: FolderNode[];
}

function buildTree(folders: DriveFolder[]): FolderNode[] {
  const byParent = new Map<number | null, DriveFolder[]>();
  for (const folder of folders) {
    const key = folder.parentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(folder);
    byParent.set(key, list);
  }
  const sortFolders = (list: DriveFolder[]) =>
    [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const seen = new Set<number>();
  const build = (parentId: number | null): FolderNode[] => {
    const children = sortFolders(byParent.get(parentId) ?? []);
    const nodes: FolderNode[] = [];
    for (const folder of children) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      nodes.push({ folder, children: build(folder.id) });
    }
    return nodes;
  };
  const tree = build(null);
  // Defensive: any folders whose parent wasn't in the active list are shown at the root.
  for (const folder of folders) {
    if (!seen.has(folder.id)) {
      seen.add(folder.id);
      tree.push({ folder, children: [] });
    }
  }
  return tree;
}

export function MoveModal({ open, items, folders, onClose, onMove }: MoveModalProps) {
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    if (items.length === 1) setSelected(items[0].parentId ?? null);
    else setSelected(null);
  }, [open, items]);

  const tree = useMemo(() => buildTree(folders), [folders]);

  const excluded = useMemo(() => {
    const result = new Set<number>();
    const stack = items.filter((item) => item.kind === 'folder').map((item) => item.id);
    while (stack.length > 0) {
      const id = stack.pop() as number;
      if (result.has(id)) continue;
      result.add(id);
      const node = folders.find((folder) => folder.id === id);
      if (!node) continue;
      for (const child of folders) {
        if (child.parentId === id) stack.push(child.id);
      }
    }
    return result;
  }, [items, folders]);

  const targetName = useMemo(() => {
    if (selected == null) return 'My Drive';
    return folders.find((folder) => folder.id === selected)?.name ?? 'My Drive';
  }, [selected, folders]);

  const alreadyThere =
    items.length > 0 && items.every((item) => (item.parentId ?? null) === selected);

  const handleMove = async () => {
    if (busy || alreadyThere) return;
    setBusy(true);
    const ok = await onMove(selected);
    if (!ok) setBusy(false);
  };

  const renderNodes = (nodes: FolderNode[], depth: number) =>
    nodes.map((node) => {
      if (excluded.has(node.folder.id)) return null;
      const isSelected = selected === node.folder.id;
      return (
        <div key={node.folder.id}>
          <button
            type="button"
            className={cx('move-row', isSelected && 'is-selected')}
            style={{ paddingLeft: 12 + depth * 22 }}
            onClick={() => setSelected(node.folder.id)}
            aria-pressed={isSelected}
          >
            <ChevronRight size={14} className={cx('move-chevron', node.children.length > 0 && 'has-children')} />
            <Folder size={17} className="move-folder-icon" />
            <span className="move-name">{node.folder.name}</span>
          </button>
          {node.children.length > 0 && renderNodes(node.children, depth + 1)}
        </div>
      );
    });

  const single = items.length === 1 ? items[0] : null;
  const title = single ? `Move “${single.name}”` : `Move ${items.length} items`;

  return (
    <Modal open={open} onClose={() => (!busy ? onClose() : undefined)} size="md" dismissible={!busy} labelledBy="move-title">
      <div className="move-modal">
        <header className="dialog-head">
          <span className="dialog-icon">
            <FolderInput size={19} />
          </span>
          <div className="dialog-head-text">
            <h2 id="move-title">{title}</h2>
            <p>Choose a folder in My Drive. Folders can&apos;t be moved inside themselves.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="move-tree" role="tree" aria-label="Destination folders">
          <button
            type="button"
            className={cx('move-row move-root', selected === null && 'is-selected')}
            onClick={() => setSelected(null)}
            aria-pressed={selected === null}
          >
            <HardDrive size={17} className="move-folder-icon" />
            <span className="move-name">My Drive</span>
            <span className="move-root-tag">root</span>
          </button>
          {renderNodes(tree, 1)}
          {tree.length === 0 && <p className="move-empty">No other folders yet — everything moves to My Drive.</p>}
        </div>

        <footer className="move-foot">
          <span className="move-target">
            {alreadyThere ? `${single ? 'Already in' : 'Already in'} ${targetName}` : `Move to ${targetName}`}
          </span>
          <div className="move-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleMove()}
              disabled={busy || alreadyThere}
            >
              {busy && <Spinner size={15} />}
              {busy ? 'Moving…' : 'Move here'}
            </button>
          </div>
        </footer>
      </div>
    </Modal>
  );
}
