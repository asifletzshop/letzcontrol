import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/Toast';
import { AppShell } from './components/AppShell';
import { FullPageLoader } from './components/Feedback';
import { LoginPage } from './pages/LoginPage';
import { SharePage } from './pages/SharePage';
import { MailPage } from './pages/MailPage';
import { DrivePage } from './pages/DrivePage';
import { AdminPage } from './pages/AdminPage';
import { DomainAdminPage } from './pages/DomainAdminPage';

function LoginRoute() {
  const { user, loading } = useAuth();
  if (loading) return <FullPageLoader label="Checking your session…" />;
  if (user) return <Navigate to="/mail" replace />;
  return <LoginPage />;
}

function ProtectedShell() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageLoader label="Opening your workspace…" />;
  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }
  return <AppShell />;
}

function AdminRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  /* SUPERADMIN - the control panel's handoff session - gets the webmail's
   * own superadmin page (with the embedded control-panel menu); a direct
   * admin@<domain> login gets the SCOPED domain panel; everyone else has
   * no business here. The role column no longer grants the panel: only a
   * superadmin session does. */
  if (user.superadmin) return <AdminPage />;
  if (user.domainAdmin) return <DomainAdminPage />;
  return <Navigate to="/mail" replace />;
}

function MailRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  /* The superadmin has the admin section only - no mailbox views. */
  if (user.superadmin) return <Navigate to="/admin" replace />;
  return <MailPage />;
}

function DriveRoute() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  /* The superadmin has the admin section only; otherwise the domain's
   * administrator may have turned Drive off: no route into it. */
  if (user.superadmin) return <Navigate to="/admin" replace />;
  if (user.driveAllowed === false) return <Navigate to="/mail" replace />;
  return <DrivePage />;
}

function HomeRedirect() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullPageLoader label="Opening your workspace…" />;
  /* Carry the query through. The panel redirects <domain>/webmail to the
   * webmail's own port when mail.<domain> does not resolve yet, and it passes
   * the domain as ?domain= precisely because an IP address names no domain -
   * dropping it here would lose the sign-up offer on exactly the path that
   * needs it. */
  return (
    <Navigate to={{ pathname: user ? '/mail' : '/login', search: location.search }} replace />
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route path="/share/:token" element={<SharePage />} />
            <Route path="/login" element={<LoginRoute />} />
            <Route element={<ProtectedShell />}>
              <Route path="/mail" element={<MailRoute />} />
              <Route path="/drive" element={<DriveRoute />} />
              <Route path="/admin" element={<AdminRoute />} />
            </Route>
            <Route path="*" element={<HomeRedirect />} />
          </Routes>
        </ToastProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
