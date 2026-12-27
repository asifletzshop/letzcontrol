import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CloudUpload,
  Eye,
  EyeOff,
  Folder,
  Image as ImageIcon,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  Star,
  User,
} from 'lucide-react';
import { Logo } from '../components/Logo';
import { Avatar } from '../components/Avatar';
import { Spinner } from '../components/Feedback';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/Toast';
import { ApiError, apiGet } from '../lib/api';

function friendlyError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Please try again.';
}

export function LoginPage() {
  const { login, register } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from || '/mail';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  /* Whether THIS domain has opened self sign-up.
   *
   * Asked from the name the page is served on - mail.<domain> and
   * <domain>/webmail both name the same domain - so "Create account" is only
   * offered where a domain administrator has actually opened it, rather than
   * being offered everywhere and refused on submit.
   *
   * The one exception is the fallback the panel redirects to when
   * mail.<domain> does not resolve yet: that lands on an IP, which names no
   * domain at all, so the domain arrives as ?domain= instead. It is used for
   * nothing but deciding whether to show the offer - the server takes the
   * domain from the address being registered, never from this.
   *
   * Until the answer arrives (or if it cannot be) the offer stays hidden: a
   * sign-up form that does not work is worse than none. */
  const queryDomain = new URLSearchParams(window.location.search).get('domain');
  const host = window.location.hostname.toLowerCase();
  const signupDomain = (queryDomain || (host.startsWith('mail.') ? host.slice(5) : host)).toLowerCase();
  const [signup, setSignup] = useState<{ domain: string | null; enabled: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<{ domain: string | null; enabled: boolean }>(
      `/auth/signup-status?domain=${encodeURIComponent(signupDomain)}`
    )
      .then((answer) => {
        if (!cancelled) setSignup(answer);
      })
      .catch(() => {
        if (!cancelled) setSignup({ domain: null, enabled: false });
      });
    return () => {
      cancelled = true;
    };
  }, [signupDomain]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);

    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }

    if (mode === 'signup') {
      const cleanName = name.trim();
      if (cleanName.length < 2 || cleanName.length > 60) {
        setError('Enter your name (2–60 characters).');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      setSubmitting(true);
      try {
        await register(cleanName, cleanEmail, password);
        toast('Your account is ready.', { tone: 'success' });
        navigate(from, { replace: true });
      } catch (err) {
        setError(friendlyError(err));
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setError('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await login(cleanEmail, password);
      toast('Welcome back!', { tone: 'success' });
      navigate(from, { replace: true });
    } catch (err) {
      setError(friendlyError(err));
      setSubmitting(false);
    }
  };

  const busy = submitting;

  return (
    <div className="login-page">
      {/* ------------------------------- Showcase ------------------------------ */}
      <section className="login-showcase" aria-label="About LetzMail">
        <div className="showcase-glow showcase-glow-a" />
        <div className="showcase-glow showcase-glow-b" />

        <div className="showcase-top">
          <Logo size={36} inverted />
          <span className="showcase-badge">
            <Sparkles size={13} />
            Mail + Drive, finally together
          </span>
        </div>

        <div className="showcase-copy">
          <h1>
            Your inbox and your files,
            <br />
            in <span>one calm place.</span>
          </h1>
          <p>
            LetzMail is a modern webmail with cloud storage built right in. Write, organize, attach and
            save — without ever leaving your inbox.
          </p>
        </div>

        <div className="showcase-stage" aria-hidden="true">
          <div className="mock-mail">
            <div className="mock-mail-top">
              <Avatar name="Maya Chen" email="maya@letzmail.dev" color="#d9480f" size={30} />
              <div className="mock-lines">
                <span className="mock-line mock-line-strong" />
                <span className="mock-line mock-line-short" />
              </div>
              <Star size={16} className="mock-star" fill="currentColor" />
            </div>
            <div className="mock-subject">Design review: LetzMail Mobile 2.4</div>
            <div className="mock-body">
              <span className="mock-line" />
              <span className="mock-line" />
              <span className="mock-line mock-line-short" />
            </div>
            <div className="mock-attach">
              <span className="mock-file-icon">PDF</span>
              <div className="mock-attach-text">
                <strong>Invoice-1088.pdf</strong>
                <span>48 KB · PDF</span>
              </div>
              <span className="mock-save-chip">
                <CloudUpload size={13} />
                Save to Drive
              </span>
            </div>
          </div>

          <div className="mock-drive">
            <div className="mock-drive-head">
              <span className="mock-drive-title">
                <Folder size={15} />
                Product Design
              </span>
              <span className="mock-drive-dots">•••</span>
            </div>
            <div className="mock-drive-grid">
              <span className="mock-tile tile-blue">
                <ImageIcon size={18} />
              </span>
              <span className="mock-tile tile-teal">
                <Folder size={18} />
              </span>
              <span className="mock-tile tile-amber">
                <Folder size={18} />
              </span>
              <span className="mock-tile tile-coral">PDF</span>
            </div>
            <div className="mock-meter">
              <div className="mock-meter-bar">
                <span style={{ width: '38%' }} />
              </div>
              <small>380 MB of 1 GB used</small>
            </div>
          </div>

          <div className="mock-toast">
            <span className="mock-toast-icon">
              <Check size={13} strokeWidth={3} />
            </span>
            Saved to Drive
          </div>
        </div>

        <ul className="showcase-features">
          <li>
            <span>
              <Check size={13} strokeWidth={3} />
            </span>
            Fast, focused webmail
          </li>
          <li>
            <span>
              <Check size={13} strokeWidth={3} />
            </span>
            1 GB of built-in storage
          </li>
          <li>
            <span>
              <Check size={13} strokeWidth={3} />
            </span>
            Attach straight from Drive
          </li>
        </ul>

        <p className="showcase-foot">A local demo workspace · Your data stays on this machine.</p>
      </section>

      {/* -------------------------------- Panel -------------------------------- */}
      <section className="login-panel">
        <div className="login-card">
          <div className="login-mobile-brand">
            <Logo size={32} />
          </div>

          <header className="login-head">
            <h2>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h2>
            <p>
              {mode === 'signup'
                ? `Pick your address and a password for ${(signup?.domain ?? signupDomain)}.`
                : 'Sign in to continue to your inbox and files.'}
            </p>
          </header>

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          <form className="login-form" onSubmit={handleSubmit} noValidate>
            {mode === 'signup' && (
              <label className="field">
                <span className="field-label">Your name</span>
                <span className="field-control">
                  <User size={17} />
                  <input
                    type="text"
                    name="name"
                    autoComplete="name"
                    placeholder="Ada Lovelace"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={busy}
                    maxLength={60}
                    autoFocus
                  />
                </span>
              </label>
            )}

            <label className="field">
              <span className="field-label">Email address</span>
              <span className="field-control">
                <Mail size={17} />
                <input
                  type="email"
                  name="email"
                  autoComplete="email"
                  placeholder={mode === 'signup' ? `you@${signup?.domain ?? signupDomain}` : 'you@letzmail.dev'}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={busy}
                  autoFocus={mode !== 'signup'}
                />
              </span>
            </label>

            <label className="field">
              <span className="field-label">Password</span>
              <span className="field-control">
                <Lock size={17} />
                <input
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                  maxLength={72}
                />
                <button
                  type="button"
                  className="field-reveal"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <button type="submit" className="btn btn-primary btn-lg login-submit" disabled={busy}>
              {submitting ? <Spinner size={17} /> : null}
              {submitting
                ? mode === 'signup'
                  ? 'Creating…'
                  : 'Signing in…'
                : mode === 'signup'
                  ? 'Create account'
                  : 'Sign in'}
              {!submitting && <ArrowRight size={17} />}
            </button>
          </form>

          {/* Offered only when this domain has actually opened sign-up -
              see the signup-status fetch above. */}
          {mode === 'signin' && signup?.enabled && (
            <p className="login-switch">
              Don&apos;t have an account?{' '}
              <button
                type="button"
                className="login-switch-link"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                  setEmail((current) => current || `@${signup.domain ?? signupDomain}`);
                }}
              >
                Create one
              </button>
            </p>
          )}
          {mode === 'signup' && (
            <p className="login-switch">
              Already have an account?{' '}
              <button
                type="button"
                className="login-switch-link"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                }}
              >
                Sign in
              </button>
            </p>
          )}

          <p className="login-legal">
            <ShieldCheck size={14} />
            Sessions are stored in a secure, HTTP-only cookie. Passwords are hashed with bcrypt.
          </p>
        </div>
      </section>
    </div>
  );
}
