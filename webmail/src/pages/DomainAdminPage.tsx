import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { HardDrive, KeyRound, Mail, Plus, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { ApiError, api, apiDelete, apiGet, apiPost } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/Toast';
import { Spinner } from '../components/Feedback';
import { ConfirmDialog } from '../components/ConfirmDialog';

/**
 * The SCOPED admin panel: `admin@<domain>` sees THIS domain's data only -
 * its mailboxes (create, reset a password, delete), its people, and its
 * Drive (allow or turn off, and the email allotment that IS the Drive
 * space). Workspace-wide controls - roles, suspensions, workspace
 * settings, security, the audit trail - stay with the master panel in the
 * control panel, which remains the only place the webmail itself is
 * configured.
 */

interface DomainMailboxes {
  domain: string;
  mailboxes: string[];
}

interface DomainPerson {
  id: number;
  name: string;
  email: string;
  avatarColor: string;
  role: string;
  disabled: boolean;
}

interface DomainPeople {
  domain: string;
  people: DomainPerson[];
}

interface DomainDrive {
  domain: string;
  driveAllowed: boolean;
  emailQuotaBytes: number | null;
  users: { email: string; usedBytes: number; policy: { driveAllowed: boolean; emailQuotaBytes: number | null } | null }[];
}

interface DomainSettings {
  domain: string;
  signupEnabled: boolean;
  driveAllowed: boolean;
  emailQuotaBytes: number | null;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function DomainAdminPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const domain = user?.domainAdmin || '';

  const [mailboxes, setMailboxes] = useState<string[]>([]);
  const [people, setPeople] = useState<DomainPerson[]>([]);
  const [driveAllowed, setDriveAllowed] = useState(true);
  const [emailQuotaMB, setEmailQuotaMB] = useState('');
  const [driveUsers, setDriveUsers] = useState<
    { email: string; usedBytes: number; policy: { driveAllowed: boolean; emailQuotaBytes: number | null } | null }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [local, setLocal] = useState('');
  const [password, setPassword] = useState('');
  /* The create form's own Drive switches - prefilled from the domain
   * defaults, saved as THIS address's policy (which outranks them). */
  const [newDrive, setNewDrive] = useState(true);
  const [newQuota, setNewQuota] = useState('');
  const [busy, setBusy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [signupEnabled, setSignupEnabled] = useState(false);
  const [savingSignup, setSavingSignup] = useState(false);
  const [confirmAddress, setConfirmAddress] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  /* Per-row "change password". */
  const [pwAddress, setPwAddress] = useState<string | null>(null);
  const [newPw, setNewPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  /* Per-row "Email space" - the address's own allowance. */
  const [spaceTarget, setSpaceTarget] = useState<string | null>(null);
  const [spaceMB, setSpaceMB] = useState('');
  const [spaceBusy, setSpaceBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [mb, pp, dr, st] = await Promise.all([
        apiGet<DomainMailboxes>('/domain/mailboxes'),
        apiGet<DomainPeople>('/domain/people'),
        apiGet<DomainDrive>('/domain/drive'),
        apiGet<DomainSettings>('/domain/settings'),
      ]);
      setMailboxes(mb.mailboxes);
      setPeople(pp.people);
      setDriveAllowed(dr.driveAllowed);
      setEmailQuotaMB(dr.emailQuotaBytes ? String(Math.round(dr.emailQuotaBytes / (1024 * 1024))) : '');
      setDriveUsers(dr.users);
      setSignupEnabled(st.signupEnabled);
      /* The create form starts from the domain defaults; what is submitted
       * becomes this address's OWN policy. */
      setNewDrive(dr.driveAllowed);
      setNewQuota(dr.emailQuotaBytes ? String(Math.round(dr.emailQuotaBytes / (1024 * 1024))) : '');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not load the domain panel.', { tone: 'error' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const l = local.trim().toLowerCase();
    if (!l) {
      toast('Enter the part before the @.', { tone: 'error' });
      return;
    }
    if (password.length < 8) {
      toast('Password must be at least 8 characters.', { tone: 'error' });
      return;
    }
    const quotaMB = newQuota.trim() === '' ? null : Number(newQuota);
    if (quotaMB !== null && (!Number.isFinite(quotaMB) || quotaMB < 1)) {
      toast('Email space must be at least 1 MB.', { tone: 'error' });
      return;
    }
    setBusy(true);
    try {
      const r = await apiPost<{ address: string }>('/domain/mailboxes', {
        local: l,
        password,
        driveAllowed: newDrive,
        emailQuotaMB: quotaMB,
      });
      toast(`${r.address} is ready.`, { tone: 'success' });
      setLocal('');
      setPassword('');
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save the mailbox.', { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const savePolicy = async () => {
    if (savingPolicy) return;
    const mb = Number(emailQuotaMB);
    if (driveAllowed && (!Number.isFinite(mb) || mb < 1)) {
      toast('Email space must be at least 1 MB.', { tone: 'error' });
      return;
    }
    setSavingPolicy(true);
    try {
      const r = await api<DomainSettings>('/domain/settings', {
        method: 'PUT',
        body: { driveAllowed, emailQuotaMB: driveAllowed ? mb : null },
      });
      setDriveAllowed(r.driveAllowed);
      setEmailQuotaMB(r.emailQuotaBytes ? String(Math.round(r.emailQuotaBytes / (1024 * 1024))) : '');
      toast(
        r.driveAllowed
          ? `Drive is on for @${domain} - ${Math.round((r.emailQuotaBytes || 0) / (1024 * 1024))} MB per address.`
          : `Drive is off for every address on @${domain}.`,
        { tone: 'success' }
      );
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save the Drive settings.', { tone: 'error' });
    } finally {
      setSavingPolicy(false);
    }
  };

  /* Self sign-up is this domain's own switch: the server derives the domain
   * from the signed-in address, so there is no field naming which domain to
   * open - an administrator can only ever open their own. */
  const saveSignup = async (enabled: boolean) => {
    if (savingSignup) return;
    setSignupEnabled(enabled); // optimistic; reverted below if it fails
    setSavingSignup(true);
    try {
      const r = await api<DomainSettings>('/domain/settings', {
        method: 'PUT',
        body: { signupEnabled: enabled },
      });
      setSignupEnabled(r.signupEnabled);
      toast(
        r.signupEnabled
          ? `People can now create an account on @${domain}.`
          : `Self sign-up is closed for @${domain}.`,
        { tone: 'success' }
      );
    } catch (err) {
      setSignupEnabled(!enabled);
      toast(err instanceof ApiError ? err.message : 'Could not save the sign-up setting.', { tone: 'error' });
    } finally {
      setSavingSignup(false);
    }
  };

  const confirmDelete = async () => {
    if (!confirmAddress || deleting) return;
    setDeleting(true);
    try {
      await apiDelete(`/domain/mailboxes/${encodeURIComponent(confirmAddress)}`);
      toast(`${confirmAddress} deleted.`, { tone: 'success' });
      setConfirmAddress(null);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not delete the mailbox.', { tone: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  const changeMailboxPassword = async () => {
    if (!pwAddress || pwBusy) return;
    if (newPw.length < 8) {
      setPwError('Password must be at least 8 characters.');
      return;
    }
    setPwBusy(true);
    setPwError(null);
    try {
      await apiPost<{ address: string }>('/domain/mailboxes', {
        local: pwAddress.split('@')[0],
        password: newPw,
      });
      toast(`Password for ${pwAddress} changed - it applies to every other mail app at once.`, {
        tone: 'success',
      });
      setPwAddress(null);
      setNewPw('');
    } catch (err) {
      setPwError(err instanceof ApiError ? err.message : 'Could not change the password.');
    } finally {
      setPwBusy(false);
    }
  };

  /* Editing an address's own email space - the number the create form set
   * and the Space column shows as "(own)". Blank sends it back to the
   * domain default rather than leaving a stale number behind. */
  /* The address's own space, or null when it is on the domain default.
   * Read from the Drive people list, which carries every account's policy -
   * an address with no override of its own simply has none. */
  const ownSpaceOf = (email: string) => {
    const own = driveUsers.find((u) => u.email === email)?.policy?.emailQuotaBytes;
    return Number(own) > 0 ? Number(own) : null;
  };

  const openSpace = (email: string) => {
    const own = ownSpaceOf(email);
    setSpaceTarget(email);
    setSpaceMB(own ? String(Math.round(own / (1024 * 1024))) : '');
  };

  const saveSpace = async () => {
    if (!spaceTarget || spaceBusy) return;
    const raw = spaceMB.trim();
    const mb = raw === '' ? null : Number(raw);
    if (mb !== null && (!Number.isFinite(mb) || mb < 1)) {
      toast('Email space must be at least 1 MB.', { tone: 'error' });
      return;
    }
    setSpaceBusy(true);
    try {
      await api<{ address: string }>(`/domain/mailboxes/${encodeURIComponent(spaceTarget)}/policy`, {
        method: 'PUT',
        body: { emailQuotaMB: mb },
      });
      toast(
        mb === null
          ? `${spaceTarget} now uses the domain default email space.`
          : `Email space for ${spaceTarget} set to ${mb} MB.`,
        { tone: 'success' }
      );
      setSpaceTarget(null);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not save the email space.', { tone: 'error' });
    } finally {
      setSpaceBusy(false);
    }
  };

  return (
    <div className="admin-page">
      <header className="admin-hero">
        <div className="admin-hero-copy">
          <span className="admin-eyebrow">
            <ShieldCheck size={13} />
            Domain administration
          </span>
          <h1>{domain}</h1>
          <p>
            Mailboxes, people and Drive for your domain only. The control panel remains the master
            administrator of this server.
          </p>
        </div>
        <div className="admin-hero-actions">
          <button
            type="button"
            className="icon-btn admin-refresh"
            onClick={() => void load()}
            aria-label="Refresh domain data"
            title="Refresh"
          >
            <RefreshCw size={17} />
          </button>
        </div>
      </header>

      <div className="admin-section">
        <div className="admin-card">
          <div className="admin-card-head">
            <h3>
              <Mail size={15} /> Mailboxes on @{domain}
            </h3>
            <span className="text-dim">{mailboxes.length} total</span>
          </div>

          {loading ? (
            <div className="admin-loading-line">
              <Spinner size={16} /> Loading…
            </div>
          ) : mailboxes.length === 0 ? (
            <p className="admin-empty-inline">No mailboxes on this domain yet - create the first one below.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Address</th>
                    <th>Email space</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {mailboxes.map((address) => (
                    <tr key={address}>
                      <td className="mono">{address}</td>
                      <td>
                        {ownSpaceOf(address) ? formatBytes(ownSpaceOf(address) as number) : 'domain default'}{' '}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => openSpace(address)}
                          aria-label={`Edit email space for ${address}`}
                        >
                          Edit
                        </button>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setPwAddress(address);
                            setNewPw('');
                            setPwError(null);
                          }}
                        >
                          <KeyRound size={14} /> Password
                        </button>{' '}
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setConfirmAddress(address)}
                        >
                          <Trash2 size={14} /> Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="admin-section">
        <div className="admin-card">
          <div className="admin-card-head">
            <h3>
              <Plus size={15} /> Create a mailbox
            </h3>
          </div>
          <form onSubmit={submit} noValidate>
            <div className="admin-form-grid">
              <label className="field">
                <span className="field-label">Address</span>
                <span className="field-control">
                  <Mail size={17} />
                  <input
                    type="text"
                    name="local"
                    autoComplete="off"
                    placeholder="name"
                    value={local}
                    onChange={(event) => setLocal(event.target.value)}
                    disabled={busy}
                    maxLength={64}
                  />
                  <span className="field-suffix">@{domain}</span>
                </span>
              </label>
              <label className="field">
                <span className="field-label">Password</span>
                <span className="field-control">
                  <ShieldCheck size={17} />
                  <input
                    type="text"
                    name="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={busy}
                    maxLength={72}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">Allow Drive for this address</span>
                <span className="field-control">
                  <input
                    type="checkbox"
                    checked={newDrive}
                    onChange={(event) => setNewDrive(event.target.checked)}
                    disabled={busy}
                  />
                </span>
              </label>
              <label className="field">
                <span className="field-label">Email space (MB) - used as Drive space</span>
                <span className="field-control">
                  <input
                    type="number"
                    min={1}
                    max={1048576}
                    value={newQuota}
                    onChange={(event) => setNewQuota(event.target.value)}
                    disabled={busy}
                    placeholder="domain default"
                  />
                </span>
              </label>
            </div>
            <p className="admin-lead">
              The Drive choices above belong to THIS address and outrank the domain defaults below. Saving an
              address that already exists resets its password - or use the <strong>Password</strong> button on
              its row. New addresses can sign in to this webmail with their own password straight away.
            </p>
            <button type="submit" className="btn btn-primary admin-new-user" disabled={busy}>
              {busy ? <Spinner size={16} /> : <Plus size={16} />}
              {busy ? 'Saving…' : 'Create mailbox'}
            </button>
          </form>
        </div>
      </div>

      <div className="admin-section">
        <div className="admin-card">
          <div className="admin-card-head">
            <h3>
              <HardDrive size={15} /> Drive on @{domain}
            </h3>
            <span className="text-dim">{driveAllowed ? 'allowed' : 'turned off'}</span>
          </div>

          <div className="admin-form-grid">
            <label className="field">
              <span className="field-label">Allow Drive for this domain</span>
              <span className="field-control">
                <input
                  type="checkbox"
                  checked={driveAllowed}
                  onChange={(event) => setDriveAllowed(event.target.checked)}
                  disabled={savingPolicy}
                />
              </span>
            </label>
            <label className="field">
              <span className="field-label">Email space (MB) - used as Drive space</span>
              <span className="field-control">
                <input
                  type="number"
                  min={1}
                  max={1048576}
                  value={emailQuotaMB}
                  onChange={(event) => setEmailQuotaMB(event.target.value)}
                  disabled={savingPolicy || !driveAllowed}
                  placeholder="512"
                />
              </span>
            </label>
          </div>
          <p className="admin-lead">
            Every address on @{domain} gets exactly this much Drive space while Drive is allowed - the email
            allotment IS the Drive space. Turning Drive off hides it for all of them and the server refuses
            Drive requests.
          </p>
          <button type="button" className="btn btn-primary admin-new-user" onClick={() => void savePolicy()} disabled={savingPolicy}>
            {savingPolicy ? <Spinner size={16} /> : <HardDrive size={16} />}
            {savingPolicy ? 'Saving…' : 'Save Drive settings'}
          </button>

          {!loading && driveUsers.length > 0 && (
            <div className="admin-table-wrap" style={{ marginTop: 14 }}>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Address</th>
                    <th>Drive used</th>
                    <th>Space</th>
                  </tr>
                </thead>
                <tbody>
                  {driveUsers.map((row) => (
                    <tr key={row.email}>
                      <td className="mono">{row.email}</td>
                      <td>{formatBytes(row.usedBytes)}</td>
                      <td>
                        {row.policy
                          ? row.policy.driveAllowed
                            ? `${row.policy.emailQuotaBytes ? formatBytes(row.policy.emailQuotaBytes) : '—'} (own)`
                            : 'Drive off (own)'
                          : 'domain default'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="admin-section">
        <div className="admin-card">
          <div className="admin-card-head">
            <h3>
              <Plus size={15} /> Self sign-up on @{domain}
            </h3>
            <span className="text-dim">{signupEnabled ? 'open' : 'closed'}</span>
          </div>
          <div className="admin-form-grid">
            <label className="field">
              <span className="field-label">Let people create an account on this domain</span>
              <span className="field-control">
                <input
                  type="checkbox"
                  checked={signupEnabled}
                  onChange={(event) => void saveSignup(event.target.checked)}
                  disabled={savingSignup}
                />
              </span>
            </label>
          </div>
          <p className="admin-lead">
            While this is open, the sign-in page at mail.@{domain} and @{domain}/webmail offers
            &ldquo;Create account&rdquo;, and anyone with an address on @{domain} can make one for themselves.
            Closed means only you add people here.
          </p>
        </div>
      </div>

      <div className="admin-section">
        <div className="admin-card">
          <div className="admin-card-head">
            <h3>
              <Users size={15} /> People on @{domain}
            </h3>
            <span className="text-dim">{people.length} account(s)</span>
          </div>
          {loading ? (
            <div className="admin-loading-line">
              <Spinner size={16} /> Loading…
            </div>
          ) : people.length === 0 ? (
            <p className="admin-empty-inline">Nobody has signed in with an address on this domain yet.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map((person) => (
                    <tr key={person.id}>
                      <td>{person.name}</td>
                      <td className="mono">{person.email}</td>
                      <td>
                        <span className={`admin-pill ${person.disabled ? 'pill-neutral' : 'pill-cobalt'}`}>
                          {person.disabled ? 'Suspended' : 'Active'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmAddress !== null}
        title="Delete mailbox"
        message={`${confirmAddress} will stop receiving mail, and its stored mail will be removed from the server.`}
        confirmLabel="Delete mailbox"
        tone="danger"
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setConfirmAddress(null)}
      />

      <ConfirmDialog
        open={spaceTarget !== null}
        title="Email space"
        message={`How much mail may ${spaceTarget || ''} keep?`}
        confirmLabel="Save"
        busy={spaceBusy}
        onConfirm={() => void saveSpace()}
        onCancel={() => setSpaceTarget(null)}
      >
        <label className="settings-field">
          <span className="settings-label">Email space (MB)</span>
          <input
            type="number"
            min={1}
            max={1048576}
            className="settings-input"
            value={spaceMB}
            placeholder="Domain default"
            onChange={(event) => setSpaceMB(event.target.value)}
            disabled={spaceBusy}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveSpace();
            }}
          />
          <small>Leave blank to use the domain&apos;s default instead of setting one for this address.</small>
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={pwAddress !== null}
        title="Change password"
        message={`Set a new password for ${pwAddress || ''}. It applies to this webmail, Roundcube and every other mail app at once.`}
        confirmLabel="Change password"
        busy={pwBusy}
        onConfirm={changeMailboxPassword}
        onCancel={() => setPwAddress(null)}
      >
        <label className="settings-field">
          <span className="settings-label">New password</span>
          <input
            type="password"
            className="settings-input"
            value={newPw}
            onChange={(event) => setNewPw(event.target.value)}
            placeholder="At least 8 characters"
            maxLength={72}
            disabled={pwBusy}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter') void changeMailboxPassword();
            }}
          />
        </label>
        {pwError && (
          <div className="form-error" role="alert">
            {pwError}
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}
