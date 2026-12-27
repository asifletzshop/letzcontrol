import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, apiGet, apiPatch, apiPost } from '../lib/api';
import type {
  MailMode,
  MailSettings,
  SessionPayload,
  User,
  WorkspaceInfo,
} from '../lib/types';

const DEFAULT_SETTINGS: MailSettings = {
  signatureHtml: '',
  autoReplyEnabled: false,
  autoReplySubject: '',
  autoReplyBody: '',
  undoSeconds: 5,
};

const DEFAULT_WORKSPACE: WorkspaceInfo = {
  name: 'LetzMail Workspace',
  allowedDomains: [],
  allowRegistration: true,
};

interface AuthContextValue {
  user: User | null;
  mailMode: MailMode;
  quotaBytes: number;
  settings: MailSettings;
  workspace: WorkspaceInfo;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setMailMode: (mode: MailMode) => void;
  /** Patch the signed-in user in memory, e.g. after an admin edits their own profile. */
  updateUser: (patch: Partial<Omit<User, 'id'>>) => void;
  updateSettings: (patch: Partial<MailSettings>) => Promise<MailSettings>;
  refreshSession: () => Promise<void>;
  setWorkspace: (patch: Partial<WorkspaceInfo>) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [mailMode, setMailMode] = useState<MailMode>('demo');
  const [quotaBytes, setQuotaBytes] = useState(1 * 1024 ** 3);
  const [settings, setSettings] = useState<MailSettings>(DEFAULT_SETTINGS);
  const [workspace, setWorkspaceState] = useState<WorkspaceInfo>(DEFAULT_WORKSPACE);
  const [loading, setLoading] = useState(true);

  const applySession = useCallback((payload: SessionPayload) => {
    setUser(payload.user);
    setMailMode(payload.mailMode);
    setQuotaBytes(payload.quotaBytes);
    setSettings(payload.settings ?? DEFAULT_SETTINGS);
    setWorkspaceState(payload.workspace ?? DEFAULT_WORKSPACE);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await apiGet<SessionPayload>('/auth/me');
        if (cancelled) return;
        applySession(payload);
      } catch {
        /* not signed in */
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applySession]);

  const refreshSession = useCallback(async () => {
    try {
      const payload = await apiGet<SessionPayload>('/auth/me');
      applySession(payload);
    } catch {
      /* keep the current session on transient errors */
    }
  }, [applySession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const payload = await apiPost<SessionPayload>('/auth/login', { email, password });
      applySession(payload);
    },
    [applySession]
  );

  const register = useCallback(
    async (name: string, email: string, password: string) => {
      const payload = await apiPost<SessionPayload>('/auth/register', { name, email, password });
      applySession(payload);
    },
    [applySession]
  );

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST', body: {} });
    } catch {
      /* clear local state even if the request failed */
    }
    setUser(null);
    setSettings(DEFAULT_SETTINGS);
  }, []);

  const updateUser = useCallback((patch: Partial<Omit<User, 'id'>>) => {
    setUser((previous) => (previous ? { ...previous, ...patch } : previous));
  }, []);

  const updateSettings = useCallback(async (patch: Partial<MailSettings>) => {
    const result = await apiPatch<{ settings: MailSettings }>('/auth/settings', patch);
    setSettings((previous) => ({ ...previous, ...result.settings }));
    return result.settings;
  }, []);

  const setWorkspace = useCallback((patch: Partial<WorkspaceInfo>) => {
    setWorkspaceState((previous) => ({ ...previous, ...patch }));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      mailMode,
      quotaBytes,
      settings,
      workspace,
      loading,
      login,
      register,
      logout,
      setMailMode,
      updateUser,
      updateSettings,
      refreshSession,
      setWorkspace,
    }),
    [
      user,
      mailMode,
      quotaBytes,
      settings,
      workspace,
      loading,
      login,
      register,
      logout,
      updateUser,
      updateSettings,
      refreshSession,
      setWorkspace,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
