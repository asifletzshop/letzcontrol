import { useEffect, useState } from 'react';
import { HardDrive, Trash2, X } from 'lucide-react';
import { Modal } from '../Modal';
import { Spinner } from '../Feedback';
import { apiGet } from '../../lib/api';
import type { StorageSummary } from '../../lib/types';
import { formatBytes, formatPercent } from '../../lib/utils';

interface StorageModalProps {
  open: boolean;
  storage: StorageSummary | null;
  onClose: () => void;
  onStorage: (storage: StorageSummary) => void;
  onEmptyTrash: () => void;
}

const BREAKDOWN = [
  { key: 'images', label: 'Images', color: '#3454f5' },
  { key: 'documents', label: 'Documents', color: '#0e9384' },
  { key: 'media', label: 'Audio & video', color: '#f0a500' },
  { key: 'other', label: 'Other files', color: '#ff6b5e' },
  { key: 'trash', label: 'In Trash', color: '#9aa3b8' },
] as const;

export function StorageModal({ open, storage, onClose, onStorage, onEmptyTrash }: StorageModalProps) {
  const [fresh, setFresh] = useState<StorageSummary | null>(storage);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFresh(storage);
    setLoading(true);
    let cancelled = false;
    apiGet<{ storage: StorageSummary }>('/drive/storage')
      .then((result) => {
        if (cancelled) return;
        setFresh(result.storage);
        onStorage(result.storage);
      })
      .catch(() => {
        /* keep showing the last known summary */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const data = fresh ?? storage;
  const used = data?.used ?? 0;
  const quota = data?.quota ?? 1;
  const usedPct = Math.min(100, (used / quota) * 100);
  const segments = data
    ? [
        { key: 'images', size: data.categories.images, color: BREAKDOWN[0].color },
        { key: 'documents', size: data.categories.documents, color: BREAKDOWN[1].color },
        { key: 'media', size: data.categories.media, color: BREAKDOWN[2].color },
        { key: 'other', size: data.categories.other, color: BREAKDOWN[3].color },
        { key: 'trash', size: data.trash, color: BREAKDOWN[4].color },
      ]
    : [];

  const values: Record<string, number> = {
    images: data?.categories.images ?? 0,
    documents: data?.categories.documents ?? 0,
    media: data?.categories.media ?? 0,
    other: data?.categories.other ?? 0,
    trash: data?.trash ?? 0,
  };

  return (
    <Modal open={open} onClose={onClose} size="md" labelledBy="storage-title">
      <div className="storage-modal">
        <header className="dialog-head">
          <span className="dialog-icon">
            <HardDrive size={19} />
          </span>
          <div className="dialog-head-text">
            <h2 id="storage-title">Storage</h2>
            <p>Emails, Drive files and Trash all share one generous quota.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        {loading && !data ? (
          <div className="storage-loading">
            <Spinner size={22} />
          </div>
        ) : (
          <>
            <div className="storage-hero">
              <div className="storage-hero-top">
                <div>
                  <span className="storage-hero-label">LetzMail Drive</span>
                  <div className="storage-hero-amount">
                    {formatBytes(used)} <span>of {formatBytes(quota)} used</span>
                  </div>
                </div>
                <span className="storage-pct">{formatPercent(usedPct)}</span>
              </div>
              <div
                className="meter meter-lg"
                role="progressbar"
                aria-label="Storage used"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(usedPct * 10) / 10}
                aria-valuetext={`${formatBytes(used)} of ${formatBytes(quota)} used`}
              >
                <span style={{ width: `${Math.max(usedPct, used > 0 ? 1.5 : 0)}%` }} />
              </div>
              <p className="storage-hero-note">
                {data && data.trash > 0
                  ? `${formatBytes(data.trash)} is sitting in Trash and still counts toward your quota.`
                  : 'Trash items count toward your quota until you empty the trash.'}
              </p>
            </div>

            <div className="storage-breakdown">
              <h3>What&apos;s using space</h3>
              <div className="storage-stack" aria-hidden="true">
                {used > 0 ? (
                  segments
                    .filter((segment) => segment.size > 0)
                    .map((segment) => (
                      <span
                        key={segment.key}
                        style={{
                          width: `${(segment.size / used) * 100}%`,
                          background: segment.color,
                        }}
                      />
                    ))
                ) : (
                  <span className="storage-stack-empty" />
                )}
              </div>
              <ul className="storage-legend">
                {BREAKDOWN.map((row) => {
                  const size = values[row.key];
                  const pctOfUsed = used > 0 ? (size / used) * 100 : 0;
                  return (
                    <li key={row.key}>
                      <span className="storage-dot" style={{ background: row.color }} />
                      <span className="storage-legend-label">
                        {row.label}
                        {row.key === 'trash' && size > 0 && <em> · frees up when emptied</em>}
                      </span>
                      <span className="storage-legend-size">{formatBytes(size)}</span>
                      <span className="storage-legend-pct">{used > 0 ? `${Math.round(pctOfUsed)}%` : '—'}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}

        <footer className="storage-foot">
          {data && data.trash > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-danger-text"
              onClick={() => {
                onClose();
                onEmptyTrash();
              }}
            >
              <Trash2 size={15} />
              Empty Trash
            </button>
          )}
          <span className="flex-spacer" />
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
