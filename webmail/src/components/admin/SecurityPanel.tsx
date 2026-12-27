import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CircleAlert,
  Clock,
  KeyRound,
  Link2,
  Mail,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Users,
} from 'lucide-react';
import { Avatar } from '../Avatar';
import { Spinner } from '../Feedback';
import { ConfirmDialog } from '../ConfirmDialog';
import { useToast } from '../Toast';
import { apiGet, apiPost } from '../../lib/api';
import type { AdminSecurityResponse } from '../../lib/types';
import { cx, formatFullDate } from '../../lib/utils';
import { ActivityFeed, relativeTime } from './ActivityFeed';
import { errorMessage } from './helpers';

interface SecurityPanelProps {
  refreshTick: number;
}

function timeUntil(iso: string): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return '—';
  const diff = time - Date.now();
  if (diff <= 0) return 'expired';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `in ${Math.max(1, minutes)}m`;
  const hours = Math.round(diff / 3_600_000);
  if (hours < 48) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

export function SecurityPanel({ refreshTick }: SecurityPanelProps) {
  const { toast } = useToast();
  const [data, setData] = useState<AdminSecurityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'revoke' | 'cleanup' | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const result = await apiGet<AdminSecurityResponse>('/admin/security');
      setData(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const cleanupExpired = async () => {
    if (busyAction) return;
    setBusyAction('cleanup');
    setError(null);
    try {
      const result = await apiPost<{ ok: boolean; removed: number }>(
        '/admin/security/cleanup-expired-sessions',
        {}
      );
      toast(
        result.removed > 0
          ? `Removed ${result.removed} expired ${result.removed === 1 ? 'session' : 'sessions'}.`
          : 'No expired sessions needed cleanup.',
        { tone: 'success' }
      );
      await load(true);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast(message, { tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  };

  const revokeOtherSessions = async () => {
    if (busyAction) return;
    setBusyAction('revoke');
    setError(null);
    try {
      const result = await apiPost<{ ok: boolean; revoked: number }>(
        '/admin/security/revoke-other-sessions',
        {}
      );
      setConfirmRevoke(false);
      toast(
        result.revoked > 0
          ? `Signed out ${result.revoked} other ${result.revoked === 1 ? 'session' : 'sessions'}.`
          : 'There were no other active sessions to sign out.',
        { tone: 'success' }
      );
      await load(true);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast(message, { tone: 'error' });
    } finally {
      setBusyAction(null);
    }
  };

  const summary = data?.summary;
  const hasData = data != null;

  return (
    <div className="admin-section security-panel">
      <div className="admin-toolbar security-toolbar">
        <div className="security-toolbar-copy">
          <h2>Security dashboard</h2>
          <p>
            Active sessions, failed sign-ins, suspended accounts and share links that are about to
            expire — in one place.
          </p>
        </div>
        <div className="security-toolbar-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void cleanupExpired()}
            disabled={loading || busyAction != null}
            title="Remove expired sessions from the database"
          >
            {busyAction === 'cleanup' ? (
              <Spinner size={14} />
            ) : (
              <Trash2 size={15} />
            )}
            Clean up expired sessions
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-danger-text"
            onClick={() => setConfirmRevoke(true)}
            disabled={loading || busyAction != null}
            title="Sign out everyone else while keeping this session"
          >
            {busyAction === 'revoke' ? <Spinner size={14} /> : <ShieldOff size={15} />}
            Revoke other sessions
          </button>
          <button
            type="button"
            className={cx('icon-btn security-refresh', loading && 'is-spinning')}
            onClick={() => void load()}
            disabled={loading || busyAction != null}
            aria-label="Refresh security data"
            title="Refresh"
          >
            <RefreshCw size={17} />
          </button>
        </div>
      </div>

      {error && (
        <div className="admin-banner-error" role="alert">
          <CircleAlert size={16} />
          <span>{error}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {!hasData && loading && (
        <div className="admin-card security-loading" role="status">
          <Spinner size={22} />
          <span>Checking sessions and security activity…</span>
        </div>
      )}

      {hasData && data && summary && (
        <>
          <div className="admin-stats security-stats">
            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-cobalt" aria-hidden="true">
                  <Activity size={19} />
                </span>
                <span className="admin-stat-label">Active sessions</span>
              </div>
              <strong className="admin-stat-value">{summary.activeSessions}</strong>
              <p className="admin-stat-sub">
                {summary.activeUsers} {summary.activeUsers === 1 ? 'person' : 'people'} signed in
                right now
              </p>
            </article>

            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-coral" aria-hidden="true">
                  <ShieldOff size={19} />
                </span>
                <span className="admin-stat-label">Failed sign-ins · 24h</span>
              </div>
              <strong className="admin-stat-value">{summary.failedLogins24h}</strong>
              <p className="admin-stat-sub">
                {summary.failedLogins24h > 0
                  ? 'Review recent sign-in activity below'
                  : 'No failed attempts in the last day'}
              </p>
            </article>

            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-amber" aria-hidden="true">
                  <Users size={19} />
                </span>
                <span className="admin-stat-label">Suspended accounts</span>
              </div>
              <strong className="admin-stat-value">{summary.suspendedUsers}</strong>
              <p className="admin-stat-sub">People who cannot sign in until restored</p>
            </article>

            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-teal" aria-hidden="true">
                  <Link2 size={19} />
                </span>
                <span className="admin-stat-label">Expiring links · 7d</span>
              </div>
              <strong className="admin-stat-value">{summary.expiringShares}</strong>
              <p className="admin-stat-sub">Shared files whose public link ends soon</p>
            </article>
          </div>

          <div className="security-footnote">
            <ShieldCheck size={14} />
            <span>
              Tracking {summary.mailAccounts} connected mailbox
              {summary.mailAccounts === 1 ? '' : 'es'} and {summary.labelsCount} label
              {summary.labelsCount === 1 ? '' : 's'}. Last checked{' '}
              {formatFullDate(summary.generatedAt)}.
            </span>
          </div>

          <div className="admin-cols">
            <div className="admin-col admin-col-main">
              <section className="admin-card security-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Active sessions</h2>
                    <p>People with a valid signed-in session, newest sign-in first.</p>
                  </div>
                  <span className="admin-pill pill-cobalt">{data.activeSessions.length} people</span>
                </div>
                {data.activeSessions.length === 0 ? (
                  <p className="admin-empty-inline">No active sessions right now.</p>
                ) : (
                  <ul className="security-session-list">
                    {data.activeSessions.map((session) => (
                      <li key={session.userId} className="security-session-row">
                        <Avatar
                          name={session.name}
                          email={session.email}
                          color={session.avatarColor}
                          size={36}
                        />
                        <div className="security-session-person">
                          <div className="security-session-name-line">
                            <strong>{session.name}</strong>
                            <span
                              className={cx(
                                'admin-pill',
                                session.role === 'admin' ? 'pill-cobalt' : 'pill-neutral'
                              )}
                            >
                              {session.role === 'admin' ? 'Admin' : 'Member'}
                            </span>
                          </div>
                          <span className="security-session-email">{session.email}</span>
                        </div>
                        <div className="security-session-metrics">
                          <span>
                            <strong>{session.sessions}</strong>{' '}
                            {session.sessions === 1 ? 'session' : 'sessions'}
                          </span>
                          <span title={formatFullDate(session.latestCreatedAt)}>
                            Signed in {relativeTime(session.latestCreatedAt)}
                          </span>
                          <span title={formatFullDate(session.expiresAt)}>
                            <Clock size={12} /> Expires {timeUntil(session.expiresAt)}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="admin-card security-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Share links expiring within 7 days</h2>
                    <p>Public links that will stop working soon. Open one to review or let it lapse.</p>
                  </div>
                  {data.expiringShares.length > 0 && (
                    <span className="admin-pill pill-amber">{data.expiringShares.length}</span>
                  )}
                </div>
                {data.expiringShares.length === 0 ? (
                  <p className="admin-empty-inline">No public share links expire in the next 7 days.</p>
                ) : (
                  <ul className="security-share-list">
                    {data.expiringShares.map((share) => (
                      <li key={share.id} className="security-share-row">
                        <span className="security-share-icon" aria-hidden="true">
                          <Link2 size={16} />
                        </span>
                        <div className="security-share-text">
                          <strong title={share.name}>{share.name}</strong>
                          <span>
                            {share.ownerName} · {share.ownerEmail}
                          </span>
                        </div>
                        <span
                          className="security-share-expiry"
                          title={formatFullDate(share.expiresAt)}
                        >
                          <Clock size={13} /> {timeUntil(share.expiresAt)}
                        </span>
                        <a
                          className="btn btn-ghost btn-sm security-share-link"
                          href={share.path}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="admin-card security-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Suspended accounts</h2>
                    <p>Accounts that are blocked from signing in until an admin restores them.</p>
                  </div>
                  {data.suspended.length > 0 && (
                    <span className="admin-pill pill-danger">{data.suspended.length}</span>
                  )}
                </div>
                {data.suspended.length === 0 ? (
                  <p className="admin-empty-inline">No suspended accounts — everyone can sign in.</p>
                ) : (
                  <ul className="security-suspended-list">
                    {data.suspended.map((person) => (
                      <li key={person.id} className="security-suspended-row">
                        <Avatar name={person.name} email={person.email} size={32} />
                        <div className="security-session-person">
                          <div className="security-session-name-line">
                            <strong>{person.name}</strong>
                            <span
                              className={cx(
                                'admin-pill',
                                person.role === 'admin' ? 'pill-cobalt' : 'pill-neutral'
                              )}
                            >
                              {person.role === 'admin' ? 'Admin' : 'Member'}
                            </span>
                          </div>
                          <span className="security-session-email">{person.email}</span>
                        </div>
                        <span
                          className="security-suspended-since"
                          title={formatFullDate(person.disabledAt)}
                        >
                          Suspended {relativeTime(person.disabledAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <div className="admin-col admin-col-side">
              <section className="admin-card security-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Recent sign-ins</h2>
                    <p>Successful and failed sign-in attempts.</p>
                  </div>
                  <KeyRound size={17} className="security-card-icon" aria-hidden="true" />
                </div>
                {data.recentLogins.length === 0 ? (
                  <p className="admin-empty-inline">No sign-in activity has been recorded yet.</p>
                ) : (
                  <ActivityFeed items={data.recentLogins} compact />
                )}
              </section>

              <section className="admin-card security-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Admin &amp; mail activity</h2>
                    <p>Recent changes made by administrators and the scheduler.</p>
                  </div>
                  <Mail size={17} className="security-card-icon" aria-hidden="true" />
                </div>
                {data.adminActions.length === 0 ? (
                  <p className="admin-empty-inline">No admin or mail actions logged yet.</p>
                ) : (
                  <ActivityFeed items={data.adminActions} compact />
                )}
              </section>
            </div>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmRevoke}
        title="Revoke all other sessions?"
        message="Everyone else signed in to LetzMail will be signed out and need to sign in again. Your own current session stays signed in."
        confirmLabel="Revoke sessions"
        tone="danger"
        busy={busyAction === 'revoke'}
        onConfirm={() => void revokeOtherSessions()}
        onCancel={() => {
          if (busyAction !== 'revoke') setConfirmRevoke(false);
        }}
      />
    </div>
  );
}
