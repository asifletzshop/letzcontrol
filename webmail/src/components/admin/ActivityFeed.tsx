import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  Ban,
  CircleCheck,
  KeyRound,
  Link2Off,
  LogIn,
  PencilLine,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type { AuditEntry } from '../../lib/types';
import { cx, formatFullDate, formatShortDate } from '../../lib/utils';

/** Compact, human-friendly "time ago" label used across the admin panel. */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = now.getTime() - date.getTime();
  if (diff < 0) return 'just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatShortDate(iso, now);
}

interface AuditVisual {
  Icon: LucideIcon;
  tone: 'cobalt' | 'amber' | 'teal' | 'coral' | 'muted';
  headline: string;
}

function auditVisual(entry: AuditEntry): AuditVisual {
  const actor = entry.actorName || 'System';
  switch (entry.action) {
    case 'auth.login':
      return { Icon: LogIn, tone: 'muted', headline: `${actor} signed in` };
    case 'auth.register':
      return { Icon: UserPlus, tone: 'teal', headline: `${actor} created an account` };
    case 'admin.user.create':
      return { Icon: UserPlus, tone: 'cobalt', headline: `${actor} created a new account for` };
    /* The control panel provisions the account when it creates the address
     * (Mail → Create mailbox), so this is how most accounts now come to
     * exist - it belongs in the feed rather than falling through to the raw
     * action name. */
    case 'provision.mailbox':
      return { Icon: UserPlus, tone: 'teal', headline: `${actor} created the account for` };
    case 'provision.mailbox.refresh':
      return { Icon: KeyRound, tone: 'muted', headline: `${actor} refreshed the mailbox link for` };
    case 'admin.user.update':
      return { Icon: PencilLine, tone: 'cobalt', headline: `${actor} updated the account for` };
    case 'admin.user.role':
      return { Icon: ShieldCheck, tone: 'amber', headline: `${actor} changed the role for` };
    case 'admin.user.password':
      return { Icon: KeyRound, tone: 'coral', headline: `${actor} reset the password for` };
    case 'admin.user.delete':
      return { Icon: Trash2, tone: 'coral', headline: `${actor} deleted the account for` };
    case 'admin.user.suspend':
      return { Icon: Ban, tone: 'coral', headline: `${actor} suspended` };
    case 'admin.user.activate':
      return { Icon: CircleCheck, tone: 'teal', headline: `${actor} reactivated` };
    case 'admin.share.revoke':
      return { Icon: Link2Off, tone: 'coral', headline: `${actor} revoked the public link` };
    default:
      return { Icon: Activity, tone: 'muted', headline: `${actor} · ${entry.action}` };
  }
}

export function ActivityFeed({ items, compact = false }: { items: AuditEntry[]; compact?: boolean }) {
  return (
    <ul className={cx('activity-feed', compact && 'is-compact')}>
      {items.map((entry) => {
        const { Icon, tone, headline } = auditVisual(entry);
        const showActorEmail = entry.actorEmail && entry.actorEmail !== entry.target;
        return (
          <li key={entry.id} className="activity-item">
            <span className={cx('activity-icon', `tone-${tone}`)} aria-hidden="true">
              <Icon size={16} />
            </span>
            <div className="activity-body">
              <p className="activity-line">
                <strong>{headline}</strong>{' '}
                {entry.target && <span className="activity-target">{entry.target}</span>}
              </p>
              {entry.detail && <p className="activity-detail">{entry.detail}</p>}
              <p className="activity-meta">
                {showActorEmail && <span>{entry.actorEmail}</span>}
                {showActorEmail && <span aria-hidden="true">·</span>}
                <time dateTime={entry.createdAt} title={formatFullDate(entry.createdAt)}>
                  {relativeTime(entry.createdAt)}
                </time>
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
