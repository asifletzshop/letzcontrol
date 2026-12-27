import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Bell,
  BellRing,
  ChevronDown,
  HardDrive,
  LogOut,
  Mail,
  Moon,
  Search,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { Logo } from './Logo';
import { Avatar } from './Avatar';
import { Menu } from './Menu';
import { GlobalSearch } from './GlobalSearch';
import { useAuth } from '../context/AuthContext';
import { useToast } from './Toast';
import { useRealtime } from '../lib/realtime';
import { applyTheme, readTheme, saveTheme, type Theme } from '../lib/theme';

type PermissionState = 'unsupported' | 'default' | 'granted' | 'denied';
type EnabledListener = (flag: boolean) => void;

function browserPermission(): PermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission as PermissionState;
}

function readNotifyPref(): boolean {
  try {
    return window.localStorage.getItem('letz.notifications') !== '0';
  } catch {
    return true;
  }
}

function saveNotifyPref(enabled: boolean) {
  try {
    window.localStorage.setItem('letz.notifications', enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
}

export function AppShell() {
  const { user, logout, mailMode, workspace, refreshSession, setWorkspace } = useAuth();
  /* The control panel's superadmin sees the admin section and NOTHING
   * else; a direct admin@<domain> login gets the scoped Domain tab; a
   * plain member gets the normal app. */
  const isSuperadmin = user?.superadmin === true;
  const isWorkspaceAdmin = isSuperadmin;
  const isDomainAdmin = !isWorkspaceAdmin && Boolean(user?.domainAdmin);
  /* Embedded in the control panel (?embed=1): show only the content - the
   * webmail's top bar would be a second header inside the panel. */
  const embedded = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('embed');
  const { toast } = useToast();
  const navigate = useNavigate();
  /* Inside the control panel everything around us is dark, so the embedded
   * view is dark too - matched to the panel rather than to this browser's
   * saved preference (which stays untouched: it is only READ here, never
   * written while embedded, and the toggle lives in the hidden top bar). */
  const [theme, setTheme] = useState<Theme>(() => (embedded ? 'dark' : readTheme()));
  const [searchOpen, setSearchOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [permission, setPermission] = useState<PermissionState>(() => browserPermission());
  const [notifyEnabled, setNotifyEnabled] = useState<boolean>(() => readNotifyPref());
  const refreshTimer = useRef<number | null>(null);
  const enabledRef = useRef<EnabledListener>(() => {});

  enabledRef.current = (flag: boolean) => setNotifyEnabled(flag);

  // Keep the browser tab title in sync with the unread count.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    applyTheme(theme);
  }, [theme]);

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next);
    saveTheme(next);
  };

  const refreshUnread = useCallback(async () => {
    try {
      const data = await (await fetch('/api/mail/folders', { credentials: 'include' })).json();
      if (typeof data?.unreadTotal === 'number') setUnread(data.unreadTotal);
    } catch {
      /* keep the badge on a failed refresh */
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void refreshUnread();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshUnread();
    }, 60000);
    return () => window.clearInterval(timer);
  }, [user, refreshUnread]);

  useEffect(() => {
    const base = unread > 0 ? `(${unread > 99 ? '99+' : unread}) ` : '';
    // MailPage may set a more specific title; we only apply the unread prefix.
    const current = document.title.replace(/^\(\d+\+?\)\s*/, '');
    if (current.startsWith('Mail')) document.title = `${base}${current}`;
  }, [unread]);

  const scheduleUnreadRefresh = useCallback(() => {
    if (refreshTimer.current != null) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      void refreshUnread();
    }, 180);
  }, [refreshUnread]);

  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refreshUnread();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshUnread]);

  useRealtime('connected', () => {
    void refreshUnread();
  });

  useRealtime('mail:changed', () => {
    scheduleUnreadRefresh();
  });

  useRealtime('mail:new', (data) => {
    scheduleUnreadRefresh();
    const subject = typeof data.subject === 'string' ? data.subject : 'New message';
    const from = typeof data.from === 'string' && data.from ? data.from : 'Someone';
    const messageId = data.messageId;
    toast(`New mail from ${from}: ${subject}`, {
      tone: 'info',
      action: { label: 'Open Mail', onClick: () => navigate('/mail') },
    });
    if (
      notifyEnabled &&
      browserPermission() === 'granted' &&
      typeof window.Notification !== 'undefined'
    ) {
      try {
        const notification = new window.Notification(`New mail from ${from}`, {
          body: subject,
          tag: messageId != null ? `letz-mail-${messageId}` : 'letz-mail',
        });
        notification.onclick = () => {
          window.focus();
          navigate('/mail');
          notification.close();
        };
      } catch {
        /* some browsers only allow notifications from a service worker */
      }
    }
  });

  useRealtime('mail:send-error', (data) => {
    const subject = typeof data.subject === 'string' ? data.subject : 'A scheduled message';
    const error = typeof data.error === 'string' ? data.error : 'The scheduled send failed.';
    toast(`Couldn't send “${subject}”: ${error}`, { tone: 'error', duration: 8000 });
  });

  useRealtime('workspace:changed', (data) => {
    if (typeof data.workspaceName === 'string' && data.workspaceName) {
      setWorkspace({ name: data.workspaceName });
    }
    void refreshSession();
  });

  // Global search shortcut.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Reflect notification permission changes (browser settings changed while open).
  useEffect(() => {
    const timer = window.setInterval(() => setPermission(browserPermission()), 4000);
    return () => window.clearInterval(timer);
  }, []);

  const handleNotifications = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      toast('This browser does not support desktop notifications.', { tone: 'info' });
      return;
    }
    if (window.Notification.permission === 'granted') {
      const next = !notifyEnabled;
      setNotifyEnabled(next);
      saveNotifyPref(next);
      toast(next ? 'Browser notifications are on.' : 'Browser notifications are off.', {
        tone: 'info',
      });
      return;
    }
    if (window.Notification.permission === 'denied') {
      toast('Notifications are blocked for this site. Allow them in your browser’s site settings first.', {
        tone: 'warning',
      });
      return;
    }
    try {
      const result = await window.Notification.requestPermission();
      setPermission(result as PermissionState);
      if (result === 'granted') {
        setNotifyEnabled(true);
        saveNotifyPref(true);
        toast('Browser notifications are on.', { tone: 'success' });
        try {
          new window.Notification('LetzMail notifications are on', {
            body: 'You’ll get a desktop alert when new mail arrives.',
          });
        } catch {
          /* ignore */
        }
      } else {
        toast('Notifications were not enabled.', { tone: 'info' });
      }
    } catch {
      toast('Could not ask for notification permission.', { tone: 'error' });
    }
  };

  if (!user) return null;

  const handleLogout = async () => {
    await logout();
    toast('Signed out. See you soon!', { tone: 'info' });
    navigate('/login', { replace: true });
  };

  const notificationsActive = permission === 'granted' && notifyEnabled;
  const notificationTitle =
    permission === 'unsupported'
      ? 'Desktop notifications are not supported in this browser'
      : permission === 'denied'
        ? 'Notifications are blocked in your browser settings'
        : notificationsActive
          ? 'Browser notifications are on — click to turn off'
          : 'Enable browser notifications for new mail';

  return (
    <div className="app-shell">
      {!embedded && (
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/mail" className="topbar-brand" aria-label={`${workspace.name} home`}>
            <Logo size={34} />
          </Link>

          <nav className="app-tabs" aria-label="Apps">
            {!isSuperadmin && (
              <NavLink
                to="/mail"
                className={({ isActive }) => `app-tab${isActive ? ' is-active' : ''}`}
              >
                <Mail size={17} />
                <span>Mail</span>
                {unread > 0 && (
                  <span className="app-tab-badge" aria-label={`${unread} unread messages`}>
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
              </NavLink>
            )}
            {!isSuperadmin && user.driveAllowed !== false && (
              <NavLink
                to="/drive"
                className={({ isActive }) => `app-tab${isActive ? ' is-active' : ''}`}
              >
                <HardDrive size={17} />
                <span>Drive</span>
              </NavLink>
            )}
            {isWorkspaceAdmin && (
              <NavLink
                to="/admin"
                aria-label="Admin"
                title="Admin panel"
                className={({ isActive }) => `app-tab app-tab-admin${isActive ? ' is-active' : ''}`}
              >
                <ShieldCheck size={17} />
                <span>Admin</span>
              </NavLink>
            )}
            {isDomainAdmin && (
              <NavLink
                to="/admin"
                aria-label="Domain panel"
                title={`Mailboxes and people for ${user.domainAdmin}`}
                className={({ isActive }) => `app-tab app-tab-admin${isActive ? ' is-active' : ''}`}
              >
                <ShieldCheck size={17} />
                <span>Domain</span>
              </NavLink>
            )}
          </nav>

          {!isSuperadmin && (
            <button
              type="button"
              className="topbar-search"
              onClick={() => setSearchOpen(true)}
              aria-label="Search mail, Drive and contacts"
              title="Search everything (Ctrl+K)"
            >
              <Search size={16} />
              <span className="topbar-search-label">Search everything…</span>
              <kbd className="topbar-search-kbd">Ctrl K</kbd>
            </button>
          )}

          <div className="topbar-right">
            {mailMode === 'demo' && (
              <span className="mode-pill" title="External email is simulated in demo mode">
                <span className="mode-dot" />
                Demo
              </span>
            )}
            {!isSuperadmin && (
              <button
                type="button"
                className={`topbar-icon-btn${notificationsActive ? ' is-on' : ''}`}
                onClick={() => void handleNotifications()}
                aria-label="Browser notifications"
                aria-pressed={notificationsActive}
                title={notificationTitle}
              >
                {notificationsActive ? <BellRing size={17} /> : <Bell size={17} />}
                {notificationsActive && <span className="notify-dot" aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              className="topbar-icon-btn"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            >
              {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <Menu
              align="end"
              width={252}
              label="Account menu"
              items={[
                { type: 'header', label: `${user.name} · ${user.email}` },
                { type: 'header', label: workspace.name },
                ...(isSuperadmin
                  ? []
                  : [
                      { label: 'Mail', icon: <Mail size={16} />, onClick: () => navigate('/mail') },
                      { label: 'LetzMail Drive', icon: <HardDrive size={16} />, onClick: () => navigate('/drive') },
                    ]),
                ...(isWorkspaceAdmin || isDomainAdmin
                  ? [
                      {
                        label: isWorkspaceAdmin ? 'Admin panel' : 'Domain panel',
                        icon: <ShieldCheck size={16} />,
                        onClick: () => navigate('/admin'),
                      },
                    ]
                  : []),
                { type: 'divider' },
                {
                  label: theme === 'dark' ? 'Light mode' : 'Dark mode',
                  icon: theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />,
                  onClick: toggleTheme,
                },
                { type: 'divider' },
                {
                  label: 'Sign out',
                  icon: <LogOut size={16} />,
                  onClick: handleLogout,
                },
              ]}
              trigger={({ open, toggle }) => (
                <button
                  type="button"
                  className={`account-button${open ? ' is-open' : ''}`}
                  onClick={toggle}
                  aria-haspopup="menu"
                  aria-expanded={open}
                >
                  <Avatar name={user.name} email={user.email} color={user.avatarColor} size={34} />
                  <span className="account-name">{user.name}</span>
                  <ChevronDown size={15} className="account-chevron" />
                </button>
              )}
            />
          </div>
        </div>
      </header>
      )}
      <main className="app-main">
        <Outlet />
      </main>
      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
