import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Ban,
  Blocks,
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Compass,
  Copy,
  Database,
  Code,
  ExternalLink,
  Folder,
  Globe,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  Link2Off,
  Mail,
  MoreHorizontal,
  Package,
  PencilLine,
  RefreshCw,
  Satellite,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  ShieldOff,
  Terminal,
  Trash2,
  UserCheck,
  Users,
  UsersRound,
  Wand2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue } from '../lib/hooks';
import { ApiError, apiDelete, apiGet, apiPatch } from '../lib/api';
import { panelOriginFor } from '../lib/panelOrigin';
import type {
  AdminOverview,
  AdminShare,
  AdminSharesResponse,
  AdminUser,
  AdminUsersResponse,
  AuditResponse,
} from '../lib/types';
import {
  copyToClipboard,
  cx,
  formatBytes,
  formatFullDate,
  formatPercent,
  formatShortDate,
} from '../lib/utils';
import { Avatar } from '../components/Avatar';
import { EmptyState, Spinner } from '../components/Feedback';
import { FileGlyph } from '../components/FileIcon';
import { Menu, type MenuEntry } from '../components/Menu';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/Toast';
import { ActivityFeed, relativeTime } from '../components/admin/ActivityFeed';
import { UserFormModal } from '../components/admin/UserFormModal';
import { ResetPasswordModal } from '../components/admin/ResetPasswordModal';
import { WorkspacePanel } from '../components/admin/WorkspacePanel';
import { SecurityPanel } from '../components/admin/SecurityPanel';
import { errorMessage } from '../components/admin/helpers';

type AdminTab = 'overview' | 'users' | 'shares' | 'activity' | 'workspace' | 'security';

const TABS: { id: AdminTab; label: string; icon: LucideIcon }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'users', label: 'People', icon: Users },
  { id: 'shares', label: 'Shared links', icon: Link2 },
  { id: 'activity', label: 'Activity', icon: ScrollText },
  { id: 'workspace', label: 'Workspace', icon: Settings },
  { id: 'security', label: 'Security', icon: ShieldCheck },
];

const USER_PAGE_SIZE = 8;
const AUDIT_PAGE_SIZE = 15;

/* The control panel's own sections - the superadmin's embedded menu.
 * Ids are the panel's route hashes, so clicking one loads
 * <panel-origin>/#/<id> in the pane beside the menu. */
const PANEL_SECTIONS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'sites', label: 'Websites', icon: Globe },
  { id: 'dns', label: 'DNS', icon: Satellite },
  { id: 'wordpress', label: 'WordPress', icon: Compass },
  { id: 'mail', label: 'Mail', icon: Mail },
  { id: 'databases', label: 'Databases', icon: Database },
  { id: 'php', label: 'PHP', icon: Code },
  { id: 'services', label: 'Services', icon: Settings },
  { id: 'servers', label: 'Servers', icon: Server },
  { id: 'files', label: 'File Manager', icon: Folder },
  { id: 'docker', label: 'Docker', icon: Box },
  { id: 'cron', label: 'Cron Jobs', icon: Clock },
  { id: 'addons', label: 'Addons', icon: Blocks },
  { id: 'nodeapps', label: 'Apps', icon: LayoutGrid },
  { id: 'terminal', label: 'Terminal', icon: Terminal },
  { id: 'setup', label: 'Setup Wizard', icon: Wand2 },
  { id: 'users', label: 'Users & Plans', icon: UsersRound },
  { id: 'backup', label: 'Backup & Restore', icon: HardDrive },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'updates', label: 'Updates', icon: Package },
];

type ConfirmState =
  | { kind: 'suspend'; user: AdminUser }
  | { kind: 'delete'; user: AdminUser }
  | { kind: 'revoke'; share: AdminShare };

function formatUptime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${s}s`;
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="admin-banner-error" role="alert">
      <CircleAlert size={16} />
      <span>{message}</span>
      <button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="admin-table-skeleton" aria-hidden="true">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="admin-skeleton-row">
          <span className="skeleton skeleton-avatar" />
          <div className="admin-skeleton-col">
            <span className="skeleton skeleton-line" style={{ width: '48%' }} />
            <span className="skeleton skeleton-line" style={{ width: '32%' }} />
          </div>
          <span className="skeleton skeleton-line" style={{ width: 68 }} />
          <span className="skeleton skeleton-line" style={{ width: 104 }} />
        </div>
      ))}
    </div>
  );
}

function ActivitySkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="admin-activity-skeleton" aria-hidden="true">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="admin-activity-skeleton-row">
          <span className="skeleton admin-skeleton-dot" />
          <div className="admin-skeleton-col">
            <span className="skeleton skeleton-line" style={{ width: '58%' }} />
            <span className="skeleton skeleton-line" style={{ width: '26%' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="admin-section" aria-hidden="true">
      <div className="admin-stats">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="admin-stat is-skeleton">
            <span className="skeleton skeleton-line" style={{ width: '38%' }} />
            <span className="skeleton skeleton-line tall" style={{ width: '55%' }} />
            <span className="skeleton skeleton-line" style={{ width: '82%' }} />
          </div>
        ))}
      </div>
      <div className="admin-cols">
        <div className="admin-col admin-col-main">
          <div className="admin-card is-skeleton">
            <span className="skeleton skeleton-line tall" style={{ width: '32%' }} />
            <span className="skeleton skeleton-line" style={{ width: '100%' }} />
            <span className="skeleton skeleton-line" style={{ width: '100%' }} />
            <span className="skeleton skeleton-line" style={{ width: '86%' }} />
          </div>
        </div>
        <div className="admin-col admin-col-side">
          <div className="admin-card is-skeleton">
            <span className="skeleton skeleton-line tall" style={{ width: '44%' }} />
            <span className="skeleton skeleton-line" style={{ width: '100%' }} />
            <span className="skeleton skeleton-line" style={{ width: '92%' }} />
            <span className="skeleton skeleton-line" style={{ width: '74%' }} />
          </div>
        </div>
      </div>
    </div>
  );
}

export function AdminPage() {
  const { user: me, updateUser } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const scrollRef = useRef<HTMLDivElement>(null);

  const tabParam = searchParams.get('tab');
  const activeTab: AdminTab = TABS.some((tab) => tab.id === tabParam) ? (tabParam as AdminTab) : 'overview';

  /* Superadmin only: the embedded control-panel menu. null = the webmail's
   * own sections below; a section id = that control-panel page loaded in
   * the pane beside the menu. */
  const [panelSection, setPanelSection] = useState<string | null>(null);
  const panelOrigin = panelOriginFor(me);
  /* ?embed=1 arrives when the CONTROL PANEL is framing this page (its own
   * Webmail admin button): the webmail then renders only its sections with
   * a plain tab bar - the panel's menu is already around it - instead of
   * the unified menu. */
  const embedded = searchParams.get('embed') === '1';

  const setTab = useCallback(
    (tab: AdminTab) => {
      setPanelSection(null);
      const next: Record<string, string> = {};
      if (embedded) next.embed = '1';
      if (tab !== 'overview') next.tab = tab;
      setSearchParams(next, { replace: true });
    },
    [setSearchParams, embedded]
  );

  /* Badge counts shared by the menu and the embedded tab bar. */
  const tabCount = (tab: { id: AdminTab }) =>
    tab.id === 'users'
      ? overview?.stats.users.total ?? usersData?.counts.total
      : tab.id === 'shares'
        ? overview?.stats.drive.shared ?? sharesData?.total
        : undefined;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  // -------------------------------------------------------------------------
  // Shared refresh signal
  // -------------------------------------------------------------------------
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = useCallback(() => setRefreshTick((tick) => tick + 1), []);
  const handleRefresh = useCallback(() => {
    refreshAll();
    setRefreshing(true);
    window.setTimeout(() => setRefreshing(false), 700);
  }, [refreshAll]);

  const [denied, setDenied] = useState(false);

  // -------------------------------------------------------------------------
  // Overview
  // -------------------------------------------------------------------------
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setOverviewLoading(true);
    setOverviewError(null);
    apiGet<AdminOverview>('/admin/overview')
      .then((data) => {
        if (alive) setOverview(data);
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 403) setDenied(true);
        else setOverviewError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setOverviewLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshTick]);

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------
  const [usersData, setUsersData] = useState<AdminUsersResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const debouncedUserSearch = useDebouncedValue(userSearch, 240);
  const [userRole, setUserRole] = useState('');
  const [userStatus, setUserStatus] = useState('');
  /* One domain of the panel's, or '' for every domain. The list itself
   * arrives with the people - the panel is the authority on which domains
   * exist, so a domain with no accounts yet is still offered, which is
   * exactly the one an administrator goes looking for. */
  const [userDomain, setUserDomain] = useState('');
  const [userPage, setUserPage] = useState(1);

  useEffect(() => {
    let alive = true;
    setUsersLoading(true);
    setUsersError(null);
    const params = new URLSearchParams({ page: String(userPage), limit: String(USER_PAGE_SIZE) });
    const search = debouncedUserSearch.trim();
    if (search) params.set('search', search);
    if (userRole) params.set('role', userRole);
    if (userStatus) params.set('status', userStatus);
    if (userDomain) params.set('domain', userDomain);
    apiGet<AdminUsersResponse>(`/admin/users?${params.toString()}`)
      .then((data) => {
        if (!alive) return;
        setUsersData(data);
        setUserPage((previous) => (previous !== data.page ? data.page : previous));
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 403) setDenied(true);
        else setUsersError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setUsersLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshTick, debouncedUserSearch, userRole, userStatus, userDomain, userPage]);

  const hasUserFilters =
    userSearch.trim() !== '' || userRole !== '' || userStatus !== '' || userDomain !== '';
  /* Type to search: the offered domains narrow as you type. Browsers filter
   * a datalist popup themselves, but only some of them and only by prefix,
   * so the options are narrowed here too - the list you see is the same
   * everywhere, and it stays short when the panel holds dozens of domains. */
  const domainQuery = userDomain.trim().toLowerCase();
  const domainOptions = (usersData?.domains ?? []).filter((d) =>
    domainQuery ? d.includes(domainQuery) : true
  );
  const userSearchPending = userSearch.trim() !== debouncedUserSearch.trim();
  const clearUserFilters = () => {
    setUserSearch('');
    setUserRole('');
    setUserStatus('');
    setUserDomain('');
    setUserPage(1);
  };

  // -------------------------------------------------------------------------
  // Shared links
  // -------------------------------------------------------------------------
  const [sharesData, setSharesData] = useState<AdminSharesResponse | null>(null);
  const [sharesLoading, setSharesLoading] = useState(true);
  const [sharesError, setSharesError] = useState<string | null>(null);
  const [shareSearch, setShareSearch] = useState('');
  const debouncedShareSearch = useDebouncedValue(shareSearch, 240);

  useEffect(() => {
    let alive = true;
    setSharesLoading(true);
    setSharesError(null);
    const search = debouncedShareSearch.trim();
    apiGet<AdminSharesResponse>(`/admin/shares${search ? `?search=${encodeURIComponent(search)}` : ''}`)
      .then((data) => {
        if (alive) setSharesData(data);
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 403) setDenied(true);
        else setSharesError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setSharesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshTick, debouncedShareSearch]);

  const shareSearchPending = shareSearch.trim() !== debouncedShareSearch.trim();

  // -------------------------------------------------------------------------
  // Activity log
  // -------------------------------------------------------------------------
  const [auditCategory, setAuditCategory] = useState('');
  const auditCategoryRef = useRef(auditCategory);
  auditCategoryRef.current = auditCategory;
  const [auditData, setAuditData] = useState<AuditResponse | null>(null);
  const [auditLoading, setAuditLoading] = useState(true);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditMoreLoading, setAuditMoreLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    setAuditLoading(true);
    setAuditError(null);
    const params = new URLSearchParams({ page: '1', limit: String(AUDIT_PAGE_SIZE) });
    if (auditCategory) params.set('category', auditCategory);
    apiGet<AuditResponse>(`/admin/audit?${params.toString()}`)
      .then((data) => {
        if (alive) setAuditData(data);
      })
      .catch((err) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 403) setDenied(true);
        else setAuditError(errorMessage(err));
      })
      .finally(() => {
        if (alive) setAuditLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshTick, auditCategory]);

  const changeAuditCategory = (next: string) => {
    if (next === auditCategory) return;
    setAuditData(null);
    setAuditMoreLoading(false);
    setAuditCategory(next);
  };

  const loadMoreAudit = async () => {
    if (!auditData || !auditData.hasMore || auditMoreLoading) return;
    const categoryAtRequest = auditCategory;
    const nextPage = auditData.page + 1;
    setAuditMoreLoading(true);
    try {
      const params = new URLSearchParams({ page: String(nextPage), limit: String(AUDIT_PAGE_SIZE) });
      if (categoryAtRequest) params.set('category', categoryAtRequest);
      const data = await apiGet<AuditResponse>(`/admin/audit?${params.toString()}`);
      if (auditCategoryRef.current !== categoryAtRequest) return;
      setAuditData((previous) =>
        previous && previous.page + 1 === data.page
          ? { ...data, items: [...previous.items, ...data.items] }
          : data
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else toast(errorMessage(err), { tone: 'error' });
    } finally {
      setAuditMoreLoading(false);
    }
  };

  // -------------------------------------------------------------------------
  // Dialogs & mutations
  // -------------------------------------------------------------------------
  const [formState, setFormState] = useState<{ mode: 'create' | 'edit'; user: AdminUser | null } | null>(null);
  const [passwordUser, setPasswordUser] = useState<AdminUser | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const defaultQuota = usersData?.defaultQuota ?? overview?.system.quotaDefault ?? 1 * 1024 ** 3;

  const handleUserSaved = (saved: AdminUser, info: { created: boolean; mailbox?: string | null }) => {
    setFormState(null);
    if (me && saved.id === me.id) updateUser({ name: saved.name, email: saved.email });
    if (info.created) {
      setUserSearch('');
      setUserRole('');
      setUserStatus('');
      setUserPage(1);
      setTab('users');
      /* The address is made with the account whenever the domain already
       * carries mail here - one action, both records - so say which of the
       * two happened rather than implying an address that does not exist. */
      toast(
        info.mailbox
          ? `Account and mailbox created for ${saved.name} (${info.mailbox}).`
          : `Account created for ${saved.name}. That domain has no mailbox on this server, so no address was made.`,
        { tone: 'success' }
      );
    } else {
      toast('Account details updated.', { tone: 'success' });
    }
    refreshAll();
  };

  const handlePasswordDone = (updated: AdminUser) => {
    setPasswordUser(null);
    const self = Boolean(me && updated.id === me.id);
    toast(
      self
        ? 'Password updated. Your other sessions were signed out.'
        : `Password updated. ${updated.name} must sign in again with the new password.`,
      { tone: 'success' }
    );
    refreshAll();
  };

  const handleToggleRole = async (target: AdminUser) => {
    const nextRole = target.role === 'admin' ? 'member' : 'admin';
    try {
      const result = await apiPatch<{ user: AdminUser }>(`/admin/users/${target.id}`, { role: nextRole });
      toast(
        nextRole === 'admin'
          ? `${result.user.name} is now an administrator.`
          : `${result.user.name} is now a member.`,
        { tone: 'success' }
      );
      refreshAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const handleReactivate = async (target: AdminUser) => {
    try {
      const result = await apiPatch<{ user: AdminUser }>(`/admin/users/${target.id}`, { disabled: false });
      toast(`${result.user.name} can sign in again.`, { tone: 'success' });
      refreshAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    }
  };

  const runConfirm = async () => {
    if (!confirm || confirmBusy) return;
    const current = confirm;
    setConfirmBusy(true);
    try {
      if (current.kind === 'suspend') {
        const result = await apiPatch<{ user: AdminUser }>(`/admin/users/${current.user.id}`, {
          disabled: true,
        });
        toast(`${result.user.name} was suspended and signed out.`, { tone: 'success' });
      } else if (current.kind === 'delete') {
        await apiDelete<{ ok: boolean }>(`/admin/users/${current.user.id}`);
        toast(`${current.user.name}'s account was deleted.`, { tone: 'success' });
        if (usersData && usersData.users.length === 1 && userPage > 1) setUserPage(userPage - 1);
      } else {
        await apiDelete<{ ok: boolean }>(`/admin/shares/${current.share.id}`);
        toast('Public link revoked. It no longer works for anyone.', { tone: 'success' });
      }
      setConfirm(null);
      refreshAll();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setConfirmBusy(false);
    }
  };

  const copyShareLink = async (share: AdminShare) => {
    const url = `${window.location.origin}/share/${share.token}`;
    const ok = await copyToClipboard(url);
    toast(
      ok
        ? 'Share link copied to clipboard.'
        : 'Could not copy automatically. Open the link and copy it from the address bar.',
      { tone: ok ? 'success' : 'warning' }
    );
  };

  let confirmCopy: { title: string; message: string; confirmLabel: string } | null = null;
  if (confirm?.kind === 'suspend') {
    confirmCopy = {
      title: `Suspend ${confirm.user.name}?`,
      message:
        "They'll be signed out of every device immediately and won't be able to sign in again until you reactivate the account. Their email and files stay safely stored.",
      confirmLabel: 'Suspend account',
    };
  } else if (confirm?.kind === 'delete') {
    const user = confirm.user;
    const messages = `${user.messageCount} ${user.messageCount === 1 ? 'message' : 'messages'}`;
    const files = `${user.driveFiles} Drive ${user.driveFiles === 1 ? 'file' : 'files'} (${formatBytes(user.driveUsed)})`;
    confirmCopy = {
      title: `Delete ${user.name}'s account?`,
      message: `This permanently removes their mailbox (${messages}) and ${files}, and turns off any public links they created. This can't be undone.`,
      confirmLabel: 'Delete account',
    };
  } else if (confirm?.kind === 'revoke') {
    confirmCopy = {
      title: 'Revoke this public link?',
      message: `“${confirm.share.name}” shared by ${confirm.share.owner.name} will stop working immediately for anyone who has the link. The file itself stays in their Drive.`,
      confirmLabel: 'Revoke link',
    };
  }

  // -------------------------------------------------------------------------
  // Render helpers
  // -------------------------------------------------------------------------
  const renderOverview = () => {
    if (overviewError) {
      if (!overview) {
        return (
          <div className="admin-section">
            <div className="admin-card">
              <EmptyState
                icon={<CircleAlert size={26} />}
                title="Couldn't load the overview"
                description={overviewError}
              >
                <button type="button" className="btn btn-primary" onClick={handleRefresh}>
                  <RefreshCw size={15} /> Try again
                </button>
              </EmptyState>
            </div>
          </div>
        );
      }
    }
    if (!overview) return <OverviewSkeleton />;

    const { stats, storageByUser, recentUsers, recentActivity, system } = overview;
    const people = stats.users;
    const mail = stats.messages;
    const drive = stats.drive;
    const quotaPct = drive.quotaTotal > 0 ? Math.min(100, (drive.used / drive.quotaTotal) * 100) : 0;
    const mailModeLabel = system.mailMode === 'smtp' ? 'SMTP relay' : 'Demo mode';
    const serviceSub = system.mailMode === 'smtp' ? 'Live outbound mail' : 'Local delivery only';

    return (
      <div className="admin-section">
        {overviewError && <ErrorBanner message={overviewError} onRetry={handleRefresh} />}

        <div className="admin-stats">
          <article className="admin-stat">
            <div className="admin-stat-top">
              <span className="admin-icon tone-cobalt" aria-hidden="true">
                <Users size={19} />
              </span>
              <span className="admin-stat-label">People</span>
            </div>
            <strong className="admin-stat-value">{people.total}</strong>
            <p className="admin-stat-sub">
              {people.active} active · {people.admins} admin{people.admins === 1 ? '' : 's'}
              {people.suspended > 0 ? ` · ${people.suspended} suspended` : ''}
            </p>
          </article>

          <article className="admin-stat">
            <div className="admin-stat-top">
              <span className="admin-icon tone-amber" aria-hidden="true">
                <Mail size={19} />
              </span>
              <span className="admin-stat-label">Messages</span>
            </div>
            <strong className="admin-stat-value">{mail.total}</strong>
            <p className="admin-stat-sub">
              {mail.unread} unread · {mail.recent} in the last 7 days
            </p>
          </article>

          <article className="admin-stat">
            <div className="admin-stat-top">
              <span className="admin-icon tone-teal" aria-hidden="true">
                <HardDrive size={19} />
              </span>
              <span className="admin-stat-label">Drive storage</span>
            </div>
            <strong className="admin-stat-value">{formatBytes(drive.used)}</strong>
            <div className={cx('admin-meter', quotaPct >= 85 && 'is-hot')} aria-hidden="true">
              <span className={cx(drive.used <= 0 && 'is-zero')} style={{ width: `${quotaPct}%` }} />
            </div>
            <p className="admin-stat-sub">
              {drive.files} file{drive.files === 1 ? '' : 's'} · {drive.shared} live link
              {drive.shared === 1 ? '' : 's'} · {formatBytes(drive.quotaTotal)} allocated
            </p>
          </article>

          <article className="admin-stat">
            <div className="admin-stat-top">
              <span className="admin-icon tone-coral" aria-hidden="true">
                <Server size={19} />
              </span>
              <span className="admin-stat-label">Delivery</span>
            </div>
            <strong className="admin-stat-value admin-stat-value-sm">{mailModeLabel}</strong>
            <p className="admin-stat-sub">
              {serviceSub} · up {formatUptime(system.uptimeSeconds)} · v{system.appVersion}
            </p>
          </article>
        </div>

        <div className="admin-cols">
          <div className="admin-col admin-col-main">
            <section className="admin-card" aria-label="Storage by person">
              <header className="admin-card-head">
                <div>
                  <h2>Storage by person</h2>
                  <p>Drive usage against each account&apos;s quota. Files in Trash still count.</p>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('users')}>
                  Manage people
                </button>
              </header>
              {storageByUser.length === 0 ? (
                <p className="admin-empty-inline">No accounts yet.</p>
              ) : (
                <ul className="storage-list">
                  {storageByUser.map((person) => {
                    const pct =
                      person.quota > 0 ? Math.min(100, (person.used / person.quota) * 100) : 0;
                    return (
                      <li key={person.id} className="storage-row">
                        <Avatar
                          name={person.name}
                          email={person.email}
                          color={person.avatarColor}
                          size={34}
                        />
                        <div className="storage-info">
                          <div className="storage-line">
                            <span className="storage-name">
                              {person.name}
                              {person.role === 'admin' && (
                                <span className="admin-pill pill-cobalt">Admin</span>
                              )}
                            </span>
                            <span className="storage-figure">
                              <strong>{formatBytes(person.used)}</strong> of {formatBytes(person.quota)}
                            </span>
                          </div>
                          <div
                            className={cx('admin-meter', 'is-thin', pct >= 85 && 'is-hot')}
                            aria-hidden="true"
                          >
                            <span
                              className={cx(person.used <= 0 && 'is-zero')}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <p className="storage-meta">
                            {person.email} · {person.files} file{person.files === 1 ? '' : 's'}
                            {person.shared > 0
                              ? ` · ${person.shared} shared link${person.shared === 1 ? '' : 's'}`
                              : ''}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="admin-card" aria-label="Newest accounts">
              <header className="admin-card-head">
                <div>
                  <h2>Newest accounts</h2>
                  <p>Who joined the workspace most recently.</p>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('users')}>
                  All people
                </button>
              </header>
              {recentUsers.length === 0 ? (
                <p className="admin-empty-inline">No accounts yet.</p>
              ) : (
                <ul className="member-list">
                  {recentUsers.map((person) => (
                    <li key={person.id} className="member-row">
                      <Avatar
                        name={person.name}
                        email={person.email}
                        color={person.avatarColor}
                        size={34}
                      />
                      <div className="member-info">
                        <strong>{person.name}</strong>
                        <span>{person.email}</span>
                      </div>
                      <div className="member-side">
                        <span className="member-pills">
                          <span
                            className={cx(
                              'admin-pill',
                              person.role === 'admin' ? 'pill-cobalt' : 'pill-neutral'
                            )}
                          >
                            {person.role === 'admin' ? 'Admin' : 'Member'}
                          </span>
                          {person.disabledAt && <span className="admin-pill pill-danger">Suspended</span>}
                        </span>
                        <span className="member-joined" title={formatFullDate(person.createdAt)}>
                          Joined {formatShortDate(person.createdAt)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="admin-col admin-col-side">
            <section className="admin-card" aria-label="Recent activity">
              <header className="admin-card-head">
                <div>
                  <h2>Recent activity</h2>
                  <p>Sign-ins and admin changes.</p>
                </div>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTab('activity')}>
                  View all
                </button>
              </header>
              {recentActivity.length === 0 ? (
                <p className="admin-empty-inline">No activity yet.</p>
              ) : (
                <ActivityFeed items={recentActivity} compact />
              )}
            </section>

            <section className="admin-card" aria-label="Workspace and delivery">
              <header className="admin-card-head">
                <div>
                  <h2>Workspace &amp; delivery</h2>
                  <p>How this LetzMail instance is running.</p>
                </div>
              </header>
              <dl className="admin-facts">
                <div>
                  <dt>Mail transport</dt>
                  <dd>
                    <span
                      className={cx('admin-pill', system.mailMode === 'smtp' ? 'pill-teal' : 'pill-amber')}
                    >
                      {mailModeLabel}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Default quota</dt>
                  <dd>{formatBytes(system.quotaDefault)}</dd>
                </div>
                <div>
                  <dt>Max upload</dt>
                  <dd>{formatBytes(system.maxUpload)}</dd>
                </div>
                <div>
                  <dt>Database size</dt>
                  <dd>{formatBytes(system.dbSize)}</dd>
                </div>
                <div>
                  <dt>Uptime</dt>
                  <dd>{formatUptime(system.uptimeSeconds)}</dd>
                </div>
                <div>
                  <dt>Runtime</dt>
                  <dd>
                    Node {system.node} · v{system.appVersion}
                  </dd>
                </div>
                <div>
                  <dt>Environment</dt>
                  <dd>{system.env}</dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </div>
    );
  };

  const renderUserRow = (target: AdminUser) => {
    const isSelf = me?.id === target.id;
    const suspended = Boolean(target.disabledAt);
    const pct = target.effectiveQuota > 0 ? Math.min(100, (target.driveUsed / target.effectiveQuota) * 100) : 0;
    const itemMenu: MenuEntry[] = [
      {
        label: 'Edit details',
        icon: <PencilLine size={16} />,
        onClick: () => setFormState({ mode: 'edit', user: target }),
      },
      {
        label: 'Reset password',
        icon: <KeyRound size={16} />,
        onClick: () => setPasswordUser(target),
      },
      { type: 'divider' },
      /* Demote only: promotion into workspace administration is refused by
       * the server - the control panel admin is the only superadmin. */
      ...(target.role === 'admin'
        ? [
            {
              label: 'Change to member',
              icon: <ShieldCheck size={16} />,
              disabled: isSelf,
              hint: isSelf ? 'Your account' : undefined,
              onClick: () => void handleToggleRole(target),
            } as MenuEntry,
          ]
        : []),
      suspended
        ? {
            label: 'Reactivate account',
            icon: <UserCheck size={16} />,
            onClick: () => void handleReactivate(target),
          }
        : {
            label: 'Suspend account',
            icon: <Ban size={16} />,
            danger: true,
            disabled: isSelf,
            hint: isSelf ? 'Your account' : undefined,
            onClick: () => setConfirm({ kind: 'suspend', user: target }),
          },
      { type: 'divider' },
      {
        label: 'Delete account',
        icon: <Trash2 size={16} />,
        danger: true,
        disabled: isSelf,
        hint: isSelf ? 'Your account' : undefined,
        onClick: () => setConfirm({ kind: 'delete', user: target }),
      },
    ];

    return (
      <tr key={target.id} className={cx(suspended && 'is-suspended')}>
        <td className="col-user">
          <div className="user-cell">
            <Avatar name={target.name} email={target.email} color={target.avatarColor} size={38} />
            <div className="user-cell-text">
              <strong className="user-name">
                {target.name}
                {isSelf && <span className="you-tag">You</span>}
              </strong>
              <span className="user-email">{target.email}</span>
            </div>
          </div>
        </td>
        <td className="col-role">
          <span className={cx('admin-pill', target.role === 'admin' ? 'pill-cobalt' : 'pill-neutral')}>
            {target.role === 'admin' ? 'Admin' : 'Member'}
          </span>
        </td>
        <td className="col-status">
          <span className={cx('admin-pill', suspended ? 'pill-danger' : 'pill-teal')}>
            <span className="pill-dot" aria-hidden="true" />
            {suspended ? 'Suspended' : 'Active'}
          </span>
        </td>
        <td className="col-storage" data-label="Storage">
          <div className="table-storage">
            <div className="table-storage-line">
              <strong>{formatBytes(target.driveUsed)}</strong>
              <span>of {formatBytes(target.effectiveQuota)}</span>
              <em>{target.quotaBytes == null ? 'default' : 'custom'}</em>
            </div>
            <div className={cx('admin-meter', 'is-thin', pct >= 85 && 'is-hot')} aria-hidden="true">
              <span
                className={cx(target.driveUsed <= 0 && 'is-zero')}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </td>
        <td className="col-mail" data-label="Mail">
          <strong>{target.messageCount}</strong>
          <span>{target.unreadCount > 0 ? `${target.unreadCount} unread` : 'all read'}</span>
        </td>
        <td className="col-last" data-label="Last active">
          <span title={target.lastLoginAt ? formatFullDate(target.lastLoginAt) : 'Never signed in'}>
            {target.lastLoginAt ? relativeTime(target.lastLoginAt) : 'Never'}
          </span>
        </td>
        <td className="col-actions">
          <Menu
            label={`Actions for ${target.name}`}
            align="end"
            width={236}
            items={itemMenu}
            trigger={({ open, toggle }) => (
              <button
                type="button"
                className={cx('icon-btn icon-btn-sm admin-more-btn', open && 'is-open')}
                onClick={toggle}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={`Manage ${target.name}`}
              >
                <MoreHorizontal size={18} />
              </button>
            )}
          />
        </td>
      </tr>
    );
  };

  const renderUsers = () => {
    const rows = usersData?.users ?? [];
    const total = usersData?.total ?? 0;
    const page = usersData?.page ?? userPage;
    const limit = usersData?.limit ?? USER_PAGE_SIZE;
    const from = total === 0 ? 0 : (page - 1) * limit + 1;
    const to = Math.min(total, page * limit);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    return (
      <div className="admin-section">
        <div className="admin-toolbar">
          <div className="search-field admin-search">
            <Search size={16} />
            <input
              type="search"
              value={userSearch}
              onChange={(event) => {
                setUserSearch(event.target.value);
                setUserPage(1);
              }}
              placeholder="Search by name or email"
              aria-label="Search accounts"
              spellCheck={false}
            />
            {userSearch && (
              <button
                type="button"
                className="search-clear"
                onClick={() => {
                  setUserSearch('');
                  setUserPage(1);
                }}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="admin-filters">
            {/* Type to search the panel's domains, then pick one. A datalist
             * gives the type-to-search behaviour natively - no custom popup
             * to keep in sync with the keyboard - and the value stays a plain
             * string the query can carry. */}
            <span className="admin-select admin-domain-filter">
              <Globe size={14} aria-hidden="true" className="admin-domain-icon" />
              <input
                type="text"
                list="people-domains"
                value={userDomain}
                onChange={(event) => {
                  setUserDomain(event.target.value.trim().toLowerCase());
                  setUserPage(1);
                }}
                placeholder="All domains"
                aria-label="Filter by domain"
                spellCheck={false}
                autoComplete="off"
              />
              {userDomain && (
                <button
                  type="button"
                  className="search-clear"
                  onClick={() => {
                    setUserDomain('');
                    setUserPage(1);
                  }}
                  aria-label="Clear domain filter"
                >
                  <X size={14} />
                </button>
              )}
              <datalist id="people-domains">
                {domainOptions.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </span>
            <span className="admin-select">
              <select
                aria-label="Filter by role"
                value={userRole}
                onChange={(event) => {
                  setUserRole(event.target.value);
                  setUserPage(1);
                }}
              >
                <option value="">All roles</option>
                <option value="admin">Admins</option>
                <option value="member">Members</option>
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            <span className="admin-select">
              <select
                aria-label="Filter by status"
                value={userStatus}
                onChange={(event) => {
                  setUserStatus(event.target.value);
                  setUserPage(1);
                }}
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
            {hasUserFilters && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={clearUserFilters}>
                <X size={14} /> Clear filters
              </button>
            )}
            {(usersLoading || userSearchPending) && (
              <Spinner size={14} className="inline-spinner admin-toolbar-spinner" />
            )}
          </div>
        </div>

        {usersError && usersData && <ErrorBanner message={usersError} onRetry={handleRefresh} />}

        <section className="admin-card admin-table-card" aria-label="Team accounts">
          {usersData ? (
            rows.length > 0 ? (
              <div className="admin-table-wrap">
                <table className="admin-table users-table">
                  <thead>
                    <tr>
                      <th scope="col">User</th>
                      <th scope="col">Role</th>
                      <th scope="col">Status</th>
                      <th scope="col">Storage</th>
                      <th scope="col">Mail</th>
                      <th scope="col">Last active</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>{rows.map(renderUserRow)}</tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                icon={<Users size={26} />}
                title={hasUserFilters ? 'No people match these filters' : 'No accounts yet'}
                description={
                  hasUserFilters
                    ? 'Try a different search or clear the filters to see everyone.'
                    : 'Accounts are created from the control panel: Mail → Mailboxes → Create mailbox. The address and this account are made together.'
                }
              >
                {hasUserFilters ? (
                  <button type="button" className="btn btn-soft" onClick={clearUserFilters}>
                    Clear filters
                  </button>
                ) : null}
              </EmptyState>
            )
          ) : usersLoading ? (
            <TableSkeleton rows={5} />
          ) : (
            <EmptyState
              icon={<CircleAlert size={26} />}
              title="Couldn't load accounts"
              description={usersError ?? 'Something went wrong. Please try again.'}
            >
              <button type="button" className="btn btn-primary" onClick={handleRefresh}>
                <RefreshCw size={15} /> Try again
              </button>
            </EmptyState>
          )}

          {usersData && (
            <footer className="admin-table-foot">
              <span className="admin-table-count">
                {total === 0
                  ? 'No accounts'
                  : `Showing ${from}–${to} of ${total} ${total === 1 ? 'account' : 'accounts'}`}
              </span>
              {total > limit && (
                <div className="admin-pager">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setUserPage((previous) => Math.max(1, previous - 1))}
                    disabled={page <= 1 || usersLoading}
                  >
                    <ChevronLeft size={15} /> Previous
                  </button>
                  <span className="admin-pager-count">
                    Page {page} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setUserPage((previous) => previous + 1)}
                    disabled={!usersData.hasMore || usersLoading}
                  >
                    Next <ChevronRight size={15} />
                  </button>
                </div>
              )}
            </footer>
          )}
        </section>
      </div>
    );
  };

  const renderShares = () => {
    const items = sharesData?.items ?? [];
    const searchTerm = debouncedShareSearch.trim();
    return (
      <div className="admin-section">
        <p className="admin-lead">
          Public links let anyone with the URL view and download a file — no sign-in needed. Revoking
          a link turns it off immediately for everyone.
        </p>

        <div className="admin-toolbar">
          <div className="search-field admin-search">
            <Search size={16} />
            <input
              type="search"
              value={shareSearch}
              onChange={(event) => setShareSearch(event.target.value)}
              placeholder="Search by file or owner"
              aria-label="Search shared links"
              spellCheck={false}
            />
            {shareSearch && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setShareSearch('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
          {(sharesLoading || shareSearchPending) && (
            <Spinner size={14} className="inline-spinner admin-toolbar-spinner" />
          )}
        </div>

        {sharesError && sharesData && <ErrorBanner message={sharesError} onRetry={handleRefresh} />}

        <section className="admin-card admin-table-card" aria-label="Live public links">
          {sharesData ? (
            items.length > 0 ? (
              <div className="admin-table-wrap">
                <table className="admin-table shares-table">
                  <thead>
                    <tr>
                      <th scope="col">File</th>
                      <th scope="col">Shared by</th>
                      <th scope="col">Last updated</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((share) => (
                      <tr key={share.id}>
                        <td className="col-file">
                          <div className="share-cell">
                            <FileGlyph
                              name={share.name}
                              mime={share.mime}
                              category={share.category}
                              size="md"
                            />
                            <div className="share-cell-text">
                              <strong>{share.name}</strong>
                              <span>
                                {formatBytes(share.size)} · Public link
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="col-owner" data-label="Shared by">
                          <div className="owner-cell">
                            <Avatar
                              name={share.owner.name}
                              email={share.owner.email}
                              color={share.owner.avatarColor}
                              size={30}
                            />
                            <div>
                              <strong>{share.owner.name}</strong>
                              <span>{share.owner.email}</span>
                            </div>
                          </div>
                        </td>
                        <td className="col-updated" data-label="Updated">
                          <span title={formatFullDate(share.updatedAt)}>
                            {relativeTime(share.updatedAt)}
                          </span>
                        </td>
                        <td className="col-actions">
                          <div className="share-actions">
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              onClick={() => void copyShareLink(share)}
                              aria-label={`Copy link for ${share.name}`}
                              title="Copy link"
                            >
                              <Copy size={15} />
                            </button>
                            <a
                              className="icon-btn icon-btn-sm"
                              href={`/share/${encodeURIComponent(share.token)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Open public page for ${share.name}`}
                              title="Open public page"
                            >
                              <ExternalLink size={15} />
                            </a>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger-text"
                              onClick={() => setConfirm({ kind: 'revoke', share })}
                            >
                              <Link2Off size={14} /> Revoke
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                icon={<Link2 size={26} />}
                title={searchTerm ? 'No links match your search' : 'No public links are live'}
                description={
                  searchTerm
                    ? 'Try a different file or owner name.'
                    : 'When someone turns on sharing for a Drive file, their link shows up here so you can review or revoke it.'
                }
              >
                {searchTerm && (
                  <button type="button" className="btn btn-soft" onClick={() => setShareSearch('')}>
                    Clear search
                  </button>
                )}
              </EmptyState>
            )
          ) : sharesLoading ? (
            <TableSkeleton rows={3} />
          ) : (
            <EmptyState
              icon={<CircleAlert size={26} />}
              title="Couldn't load shared links"
              description={sharesError ?? 'Something went wrong. Please try again.'}
            >
              <button type="button" className="btn btn-primary" onClick={handleRefresh}>
                <RefreshCw size={15} /> Try again
              </button>
            </EmptyState>
          )}

          {sharesData && items.length > 0 && (
            <footer className="admin-table-foot">
              <span className="admin-table-count">
                {items.length} live {items.length === 1 ? 'link' : 'links'}
                {searchTerm ? ` matching “${searchTerm}”` : ''}
              </span>
            </footer>
          )}
        </section>
      </div>
    );
  };

  const renderActivity = () => {
    const items = auditData?.items ?? [];
    const categories = [
      { id: '', label: 'All activity' },
      { id: 'admin', label: 'Admin changes' },
      { id: 'auth', label: 'Sign-ins' },
    ];
    return (
      <div className="admin-section">
        <div className="admin-toolbar">
          <div className="admin-segmented" role="tablist" aria-label="Activity category">
            {categories.map((option) => (
              <button
                key={option.id || 'all'}
                type="button"
                role="tab"
                aria-selected={auditCategory === option.id}
                className={cx('admin-segment', auditCategory === option.id && 'is-active')}
                onClick={() => changeAuditCategory(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <span className="admin-toolbar-note">
            {auditData
              ? `${auditData.total} ${auditData.total === 1 ? 'entry' : 'entries'}`
              : 'Loading…'}
          </span>
        </div>

        {auditError && auditData && <ErrorBanner message={auditError} onRetry={handleRefresh} />}

        <section className="admin-card admin-activity-card" aria-label="Activity log">
          {auditData ? (
            items.length > 0 ? (
              <>
                <ActivityFeed items={items} />
                {auditData.hasMore && (
                  <div className="admin-load-more">
                    <button
                      type="button"
                      className="btn btn-soft"
                      onClick={() => void loadMoreAudit()}
                      disabled={auditMoreLoading}
                    >
                      {auditMoreLoading ? <Spinner size={15} /> : <ChevronDown size={15} />}
                      {auditMoreLoading
                        ? 'Loading…'
                        : `Load older entries (${auditData.total - items.length} more)`}
                    </button>
                  </div>
                )}
                {auditLoading && (
                  <div className="admin-loading-line">
                    <Spinner size={13} className="inline-spinner" /> Refreshing…
                  </div>
                )}
              </>
            ) : (
              <EmptyState
                icon={<Activity size={26} />}
                title="No activity here yet"
                description={
                  auditCategory === 'admin'
                    ? 'Admin changes like password resets, role updates and revoked links will appear here.'
                    : auditCategory === 'auth'
                      ? 'Sign-ins and new account registrations will appear here.'
                      : 'Sign-ins and admin changes will appear here as people use the workspace.'
                }
              />
            )
          ) : auditLoading ? (
            <ActivitySkeleton rows={6} />
          ) : (
            <EmptyState
              icon={<CircleAlert size={26} />}
              title="Couldn't load activity"
              description={auditError ?? 'Something went wrong. Please try again.'}
            >
              <button type="button" className="btn btn-primary" onClick={handleRefresh}>
                <RefreshCw size={15} /> Try again
              </button>
            </EmptyState>
          )}
        </section>
      </div>
    );
  };

  // -------------------------------------------------------------------------
  // Guard states
  // -------------------------------------------------------------------------
  if (denied) {
    return (
      <div className="admin-page admin-page-denied">
        <div className="admin-denied-card">
          <EmptyState
            icon={<ShieldOff size={28} />}
            title="Administrator access required"
            description="Your account doesn't have permission to open the admin panel. If your role was just changed, ask another administrator for help."
          >
            <button type="button" className="btn btn-primary" onClick={() => navigate('/mail')}>
              Back to Mail
            </button>
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-page">
      <div className="admin-body">
        {/* One menu, panel-first: the control panel's own sections, then the
            webmail's admin sections as PART of the same menu - the superadmin
            is a section of the control panel, not a separate page. */}
        {!embedded && (
          <aside className="panel-menu" aria-label="Control panel and webmail admin sections">
            <div className="panel-menu-head">
              <ShieldCheck size={14} />
              Control panel
            </div>
            {PANEL_SECTIONS.map((section) => {
              const Icon = section.icon;
              return (
                <button
                  key={section.id}
                  type="button"
                  className={cx('panel-menu-item', panelSection === section.id && 'is-active')}
                  onClick={() => setPanelSection(section.id)}
                >
                  <Icon size={15} />
                  <span>{section.label}</span>
                </button>
              );
            })}

            <div className="panel-menu-head panel-menu-subhead">Webmail admin</div>
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const count = tabCount(tab);
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={cx(
                    'panel-menu-item',
                    panelSection === null && activeTab === tab.id && 'is-active'
                  )}
                  onClick={() => {
                    setPanelSection(null);
                    setTab(tab.id);
                  }}
                >
                  <Icon size={15} />
                  <span>{tab.label}</span>
                  {count != null && <span className="panel-menu-count">{count}</span>}
                </button>
              );
            })}
          </aside>
        )}

        <div className="admin-main">
          <div className="panel-pane-head">
            <span className="panel-pane-title">
              {panelSection
                ? PANEL_SECTIONS.find((s) => s.id === panelSection)?.label
                : TABS.find((tab) => tab.id === activeTab)?.label}
            </span>
            <span className="panel-pane-actions">
              <button
                type="button"
                className={cx('icon-btn admin-refresh', refreshing && 'is-spinning')}
                onClick={handleRefresh}
                aria-label="Refresh"
                title="Refresh"
              >
                <RefreshCw size={17} />
              </button>
              {/* No "New user" here on purpose: accounts are created from the
                  control panel's Mail → Create mailbox, which makes the
                  address and this account together. One place to create. */}
            </span>
          </div>

          {/* Embedded (inside the control panel): the panel's menu is
              already around us, so the webmail keeps only its own tab bar. */}
          {embedded && (
            <div className="admin-tabbar">
              <nav className="admin-tabs" aria-label="Webmail admin sections">
                {TABS.map((tab) => {
                  const Icon = tab.icon;
                  const count = tabCount(tab);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      className={cx('admin-tab', activeTab === tab.id && 'is-active')}
                      onClick={() => setTab(tab.id)}
                      aria-current={activeTab === tab.id ? 'page' : undefined}
                    >
                      <Icon size={16} />
                      <span>{tab.label}</span>
                      {count != null && <span className="admin-tab-count">{count}</span>}
                    </button>
                  );
                })}
              </nav>
            </div>
          )}

          {panelSection && !embedded ? (
            <iframe
              className="admin-panel-frame"
              src={`${panelOrigin}/#/${panelSection}`}
              title={`Control panel — ${PANEL_SECTIONS.find((s) => s.id === panelSection)?.label ?? ''}`}
            />
          ) : (
            <div
              className="admin-scroll"
              ref={scrollRef}
              role="region"
              aria-label={`${TABS.find((tab) => tab.id === activeTab)?.label ?? 'Admin'} section`}
            >
              {activeTab === 'overview' && renderOverview()}
              {activeTab === 'users' && renderUsers()}
              {activeTab === 'shares' && renderShares()}
              {activeTab === 'activity' && renderActivity()}
              {activeTab === 'workspace' && <WorkspacePanel refreshTick={refreshTick} />}
              {activeTab === 'security' && <SecurityPanel refreshTick={refreshTick} />}
            </div>
          )}
        </div>
      </div>

      <UserFormModal
        open={formState !== null}
        mode={formState?.mode ?? 'create'}
        user={formState?.user ?? null}
        isSelf={formState?.user != null && formState.user.id === me?.id}
        defaultQuota={defaultQuota}
        onClose={() => setFormState(null)}
        onSaved={handleUserSaved}
      />
      <ResetPasswordModal
        open={passwordUser !== null}
        user={passwordUser}
        isSelf={passwordUser != null && passwordUser.id === me?.id}
        onClose={() => setPasswordUser(null)}
        onDone={handlePasswordDone}
      />
      <ConfirmDialog
        open={confirmCopy !== null}
        title={confirmCopy?.title ?? ''}
        message={confirmCopy?.message}
        confirmLabel={confirmCopy?.confirmLabel}
        tone="danger"
        busy={confirmBusy}
        onConfirm={() => void runConfirm()}
        onCancel={() => {
          if (!confirmBusy) setConfirm(null);
        }}
      />
    </div>
  );
}
