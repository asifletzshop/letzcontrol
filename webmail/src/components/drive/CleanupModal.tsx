import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Copy,
  FolderX,
  HardDrive,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { ConfirmDialog } from '../ConfirmDialog';
import { EmptyState, Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiGet, apiPost } from '../../lib/api';
import type {
  DriveCleanupDuplicate,
  DriveCleanupResponse,
  DriveItem,
  StorageSummary,
} from '../../lib/types';
import { formatBytes, formatShortDate } from '../../lib/utils';

interface CleanupModalProps {
  open: boolean;
  onClose: () => void;
  onChanged: (storage: StorageSummary) => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

interface BulkResult {
  ok: boolean;
  affected: number;
  storage: StorageSummary;
}

export function CleanupModal({ open, onClose, onChanged }: CleanupModalProps) {
  const { toast } = useToast();
  const [data, setData] = useState<DriveCleanupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const result = await apiGet<DriveCleanupResponse>('/drive/cleanup');
      setData(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setConfirmEmpty(false);
    setBusyKey(null);
    void load();
  }, [open, load]);

  const trashIds = async (key: string, ids: number[], label: string) => {
    if (ids.length === 0 || busyKey) return;
    setBusyKey(key);
    try {
      const result = await apiPost<BulkResult>('/drive/items/bulk', {
        ids,
        action: 'trash',
      });
      toast(label, { tone: 'success' });
      onChanged(result.storage);
      await load(true);
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBusyKey(null);
    }
  };

  const removeDuplicates = (group: DriveCleanupDuplicate) => {
    const ids = group.items.filter((item) => item.id !== group.keepId).map((item) => item.id);
    void trashIds(
      `dup-${group.key}`,
      ids,
      `${ids.length} duplicate ${ids.length === 1 ? 'copy' : 'copies'} moved to Trash.`
    );
  };

  const emptyTrash = async () => {
    if (busyKey) return;
    setBusyKey('trash');
    try {
      const result = await apiPost<{ ok: boolean; removed: number; storage: StorageSummary }>(
        '/drive/trash/empty',
        {}
      );
      toast(
        result.removed > 0
          ? `Trash emptied — ${result.removed} ${result.removed === 1 ? 'item' : 'items'} removed.`
          : 'Trash is already empty.',
        { tone: 'success' }
      );
      onChanged(result.storage);
      await load(true);
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setBusyKey(null);
      setConfirmEmpty(false);
    }
  };

  const totalWaste =
    data?.duplicates.reduce((sum, group) => sum + group.wasted, 0) ?? 0;
  const hasAnything =
    data != null &&
    (data.duplicates.length > 0 ||
      data.large.length > 0 ||
      data.old.length > 0 ||
      data.emptyFolders.length > 0);

  const renderFileRow = (
    item: DriveItem,
    keyPrefix: string,
    meta: string
  ) => (
    <li key={`${keyPrefix}-${item.id}`} className="cleanup-row">
      <div className="cleanup-row-text">
        <strong title={item.name}>{item.name}</strong>
        <span>{meta}</span>
      </div>
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-danger-text"
        onClick={() =>
          void trashIds(`${keyPrefix}-${item.id}`, [item.id], `“${item.name}” moved to Trash.`)
        }
        disabled={busyKey != null}
        title={`Move ${item.name} to Trash`}
      >
        {busyKey === `${keyPrefix}-${item.id}` ? (
          <Spinner size={14} />
        ) : (
          <Trash2 size={15} />
        )}
        Trash
      </button>
    </li>
  );

  return (
    <>
      <Modal
        open={open}
        onClose={() => {
          if (!busyKey) onClose();
        }}
        size="lg"
        dismissible={busyKey == null}
        className="modal-panel cleanup-modal"
        labelledBy="cleanup-title"
      >
        <div className="cleanup">
          <header className="dialog-head">
            <span className="dialog-icon">
              <Sparkles size={19} />
            </span>
            <div className="dialog-head-text">
              <h2 id="cleanup-title">Clean up Drive</h2>
              <p>Find duplicate copies, large and old files, empty folders and Trash to free up space.</p>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void load()}
              disabled={loading || busyKey != null}
              aria-label="Refresh cleanup suggestions"
              title="Refresh"
            >
              <RefreshCw size={17} className={loading ? 'is-spinning' : undefined} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              disabled={busyKey != null}
              aria-label="Close cleanup"
              title="Close"
            >
              <X size={18} />
            </button>
          </header>

          {loading && !data && (
            <div className="cleanup-state">
              <Spinner size={24} />
              <span>Looking for ways to free up space…</span>
            </div>
          )}

          {!loading && error && !data && (
            <EmptyState
              icon={<HardDrive size={26} />}
              title="Couldn't scan your Drive"
              description={error}
            >
              <button type="button" className="btn btn-primary" onClick={() => void load()}>
                Try again
              </button>
            </EmptyState>
          )}

          {data && (
            <div className="cleanup-body">
              <div className="cleanup-summary">
                <div className="cleanup-stat">
                  <span>Storage used</span>
                  <strong>
                    {formatBytes(data.storage.used)}{' '}
                    <small>of {formatBytes(data.storage.quota)}</small>
                  </strong>
                </div>
                <div className="cleanup-stat">
                  <span>Duplicate waste</span>
                  <strong>{formatBytes(totalWaste)}</strong>
                </div>
                <div className="cleanup-stat">
                  <span>In Trash</span>
                  <strong>
                    {data.trash.count} {data.trash.count === 1 ? 'item' : 'items'}{' '}
                    <small>· {formatBytes(data.trash.size)}</small>
                  </strong>
                </div>
              </div>

              {busyKey != null && (
                <div className="cleanup-working" role="status">
                  <Spinner size={14} />
                  <span>Updating your Drive…</span>
                </div>
              )}

              <section className="cleanup-section">
                <div className="cleanup-section-head">
                  <div>
                    <h3>
                      <Copy size={16} />
                      Duplicate files
                    </h3>
                    <p>Copies with identical contents. We keep the oldest and move the extra copies to Trash.</p>
                  </div>
                  {data.duplicates.length > 0 && (
                    <span className="cleanup-pill">{formatBytes(totalWaste)} reclaimable</span>
                  )}
                </div>
                {data.duplicates.length === 0 ? (
                  <p className="cleanup-none">No duplicate files found — nicely done.</p>
                ) : (
                  <ul className="cleanup-list">
                    {data.duplicates.map((group) => {
                      const extra = group.items.length - 1;
                      const busy = busyKey === `dup-${group.key}`;
                      const keep = group.items.find((item) => item.id === group.keepId) ?? group.items[0];
                      return (
                        <li key={group.key} className="cleanup-row">
                          <div className="cleanup-row-text">
                            <strong title={group.name}>{group.name}</strong>
                            <span>
                              {group.items.length} copies · {formatBytes(group.size)} each · keep “
                              {keep.name}” from {formatShortDate(keep.createdAt)} · frees{' '}
                              {formatBytes(group.wasted)}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm btn-danger-text"
                            onClick={() => removeDuplicates(group)}
                            disabled={busyKey != null}
                          >
                            {busy ? <Spinner size={14} /> : <Trash2 size={15} />}
                            Remove {extra} {extra === 1 ? 'copy' : 'copies'}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="cleanup-section">
                <div className="cleanup-section-head">
                  <div>
                    <h3>
                      <HardDrive size={16} />
                      Large files
                    </h3>
                    <p>The biggest files in your Drive. Move any you no longer need to Trash.</p>
                  </div>
                </div>
                {data.large.length === 0 ? (
                  <p className="cleanup-none">No files to show yet.</p>
                ) : (
                  <ul className="cleanup-list">
                    {data.large.map((item) =>
                      renderFileRow(
                        item,
                        'large',
                        `${formatBytes(item.size)} · updated ${formatShortDate(item.updatedAt)}`
                      )
                    )}
                  </ul>
                )}
              </section>

              <section className="cleanup-section">
                <div className="cleanup-section-head">
                  <div>
                    <h3>
                      <CalendarClock size={16} />
                      Old files
                    </h3>
                    <p>Files you haven't changed in over 90 days.</p>
                  </div>
                </div>
                {data.old.length === 0 ? (
                  <p className="cleanup-none">Nothing older than 90 days.</p>
                ) : (
                  <ul className="cleanup-list">
                    {data.old.map((item) =>
                      renderFileRow(
                        item,
                        'old',
                        `${formatBytes(item.size)} · last changed ${formatShortDate(item.updatedAt)}`
                      )
                    )}
                  </ul>
                )}
              </section>

              <section className="cleanup-section">
                <div className="cleanup-section-head">
                  <div>
                    <h3>
                      <FolderX size={16} />
                      Empty folders
                    </h3>
                    <p>Folders with nothing inside them.</p>
                  </div>
                </div>
                {data.emptyFolders.length === 0 ? (
                  <p className="cleanup-none">No empty folders.</p>
                ) : (
                  <ul className="cleanup-list">
                    {data.emptyFolders.map((item) =>
                      renderFileRow(item, 'empty', `Folder · updated ${formatShortDate(item.updatedAt)}`)
                    )}
                  </ul>
                )}
              </section>

              <section className="cleanup-section cleanup-trash-section">
                <div className="cleanup-section-head">
                  <div>
                    <h3>
                      <Trash2 size={16} />
                      Trash
                    </h3>
                    <p>
                      {data.trash.count > 0
                        ? `${data.trash.count} ${data.trash.count === 1 ? 'item still counts' : 'items still count'} toward your storage (${formatBytes(data.trash.size)}).`
                        : 'Trash is empty.'}
                    </p>
                  </div>
                  {data.trash.count > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger-text"
                      onClick={() => setConfirmEmpty(true)}
                      disabled={busyKey != null}
                    >
                      {busyKey === 'trash' ? <Spinner size={14} /> : <Trash2 size={15} />}
                      Empty Trash
                    </button>
                  )}
                </div>
              </section>

              {!hasAnything && data.trash.count === 0 && (
                <p className="cleanup-all-clean">Your Drive is tidy — nothing to clean up right now.</p>
              )}
            </div>
          )}

          <footer className="cleanup-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busyKey != null}>
              Done
            </button>
          </footer>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmEmpty}
        title="Empty Trash?"
        message="Everything in Trash will be permanently deleted and its storage freed. This can’t be undone."
        confirmLabel="Empty Trash"
        tone="danger"
        busy={busyKey === 'trash'}
        onConfirm={() => void emptyTrash()}
        onCancel={() => {
          if (busyKey !== 'trash') setConfirmEmpty(false);
        }}
      />
    </>
  );
}
