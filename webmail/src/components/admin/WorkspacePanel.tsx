import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  CircleAlert,
  Clock,
  Globe2,
  HardDrive,
  RefreshCw,
  Save,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { useAuth } from '../../context/AuthContext';
import { apiGet, apiPatch } from '../../lib/api';
import type { AdminWorkspaceResponse, WorkspaceAdminSettings } from '../../lib/types';
import { formatBytes } from '../../lib/utils';
import {
  errorMessage,
  quotaBytesToGbInput,
  quotaGbToBytes,
} from './helpers';

interface WorkspacePanelProps {
  refreshTick: number;
}

function parseDomains(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function WorkspacePanel({ refreshTick }: WorkspacePanelProps) {
  const { toast } = useToast();
  const { refreshSession } = useAuth();
  const [data, setData] = useState<AdminWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [workspaceName, setWorkspaceName] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [useSystemQuota, setUseSystemQuota] = useState(true);
  const [quotaInput, setQuotaInput] = useState('');
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [undoSeconds, setUndoSeconds] = useState('5');
  const [securityNotifications, setSecurityNotifications] = useState(true);

  const applySettings = useCallback((next: AdminWorkspaceResponse) => {
    const settings = next.settings;
    setWorkspaceName(settings.workspaceName);
    setAllowedDomains(settings.allowedDomains.join(', '));
    setUseSystemQuota(settings.defaultQuotaBytes == null);
    setQuotaInput(
      settings.defaultQuotaBytes == null
        ? quotaBytesToGbInput(null, next.effectiveDefaultQuota)
        : quotaBytesToGbInput(settings.defaultQuotaBytes, next.effectiveDefaultQuota)
    );
    setAllowRegistration(settings.allowRegistration);
    setUndoSeconds(String(settings.undoSeconds));
    setSecurityNotifications(settings.securityNotifications);
    setFormError(null);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiGet<AdminWorkspaceResponse>('/admin/workspace');
      setData(result);
      applySettings(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [applySettings]);

  useEffect(() => {
    void load();
  }, [load, refreshTick]);

  const quota = useSystemQuota
    ? { bytes: null as number | null, error: null as string | null }
    : quotaGbToBytes(quotaInput);
  const effectivePreview =
    useSystemQuota || quota.bytes == null
      ? data?.systemDefaultQuota ?? 0
      : quota.bytes;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || loading || !data) return;
    setFormError(null);
    const cleanName = workspaceName.trim().replace(/\s+/g, ' ');
    if (cleanName.length < 2 || cleanName.length > 60) {
      setFormError('Workspace name must be between 2 and 60 characters.');
      return;
    }
    if (!useSystemQuota && quota.error) {
      setFormError(quota.error);
      return;
    }
    const undo = Number(undoSeconds);
    if (!Number.isFinite(undo) || !Number.isInteger(undo) || undo < 0 || undo > 30) {
      setFormError('Undo send window must be a whole number between 0 and 30 seconds.');
      return;
    }
    setSaving(true);
    try {
      await apiPatch<{ settings: WorkspaceAdminSettings }>('/admin/workspace', {
        workspaceName: cleanName,
        allowedDomains: parseDomains(allowedDomains),
        defaultQuotaBytes: useSystemQuota ? null : quota.bytes,
        allowRegistration,
        undoSeconds: undo,
        securityNotifications,
      });
      toast('Workspace settings saved.', { tone: 'success' });
      await load();
      void refreshSession();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const domainCounts = data?.domainCounts ?? [];
  const busy = loading || saving;

  return (
    <div className="admin-section workspace-panel">
      <div className="admin-toolbar workspace-toolbar">
        <div className="workspace-toolbar-copy">
          <h2>Workspace settings</h2>
          <p>
            Name your workspace, control who can join, and choose the storage and mail defaults
            everyone starts with.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void load()}
          disabled={busy}
        >
          <RefreshCw size={15} className={loading ? 'is-spinning' : undefined} />
          Refresh
        </button>
      </div>

      {error && !data && (
        <div className="admin-card">
          <div className="admin-banner-error" role="alert">
            <CircleAlert size={16} />
            <span>{error}</span>
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()}>
              Retry
            </button>
          </div>
        </div>
      )}

      {!data && loading && (
        <div className="admin-card workspace-loading" role="status">
          <Spinner size={22} />
          <span>Loading workspace settings…</span>
        </div>
      )}

      {data && (
        <form className="workspace-form" onSubmit={submit}>
          {error && (
            <div className="admin-banner-error" role="alert">
              <CircleAlert size={16} />
              <span>{error}</span>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()}>
                Retry
              </button>
            </div>
          )}

          <div className="admin-stats workspace-stats">
            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-cobalt" aria-hidden="true">
                  <UserRound size={19} />
                </span>
                <span className="admin-stat-label">People</span>
              </div>
              <strong className="admin-stat-value">{data.userCount}</strong>
              <p className="admin-stat-sub">Accounts in this workspace</p>
            </article>
            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-teal" aria-hidden="true">
                  <HardDrive size={19} />
                </span>
                <span className="admin-stat-label">Default storage</span>
              </div>
              <strong className="admin-stat-value admin-stat-value-sm">
                {formatBytes(data.effectiveDefaultQuota)}
              </strong>
              <p className="admin-stat-sub">
                Per person · system default {formatBytes(data.systemDefaultQuota)}
              </p>
            </article>
            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-amber" aria-hidden="true">
                  <Globe2 size={19} />
                </span>
                <span className="admin-stat-label">Email domains</span>
              </div>
              <strong className="admin-stat-value">{domainCounts.length}</strong>
              <p className="admin-stat-sub">Domains with active accounts</p>
            </article>
            <article className="admin-stat">
              <div className="admin-stat-top">
                <span className="admin-icon tone-coral" aria-hidden="true">
                  <ShieldCheck size={19} />
                </span>
                <span className="admin-stat-label">Sign-up policy</span>
              </div>
              <strong className="admin-stat-value admin-stat-value-sm">
                {data.settings.allowRegistration ? 'Open' : 'Closed'}
              </strong>
              <p className="admin-stat-sub">
                {data.settings.allowedDomains.length > 0
                  ? `${data.settings.allowedDomains.length} allowed email domain${data.settings.allowedDomains.length === 1 ? '' : 's'}`
                  : 'Any email domain may register'}
              </p>
            </article>
          </div>

          <div className="admin-cols workspace-cols">
            <div className="admin-col workspace-col-main">
              <section className="admin-card workspace-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Workspace identity</h2>
                    <p>The name shown across LetzMail, plus the domains people use to reach it.</p>
                  </div>
                </div>

                <div className="workspace-fields">
                  <label className="field">
                    <span className="field-label">Workspace name</span>
                    <span className="field-control">
                      <Globe2 size={17} />
                      <input
                        type="text"
                        value={workspaceName}
                        onChange={(event) => {
                          setWorkspaceName(event.target.value);
                          setFormError(null);
                        }}
                        placeholder="e.g. Acme Mail"
                        maxLength={60}
                        disabled={busy}
                      />
                    </span>
                    <span className="field-hint">
                      2–60 characters. Shown in the sidebar and page titles for everyone.
                    </span>
                  </label>

                  <label className="field">
                    <span className="field-label">Allowed sign-up domains</span>
                    <textarea
                      className="workspace-domains-input"
                      value={allowedDomains}
                      onChange={(event) => {
                        setAllowedDomains(event.target.value);
                        setFormError(null);
                      }}
                      placeholder="Leave blank to allow any email domain"
                      rows={2}
                      disabled={busy}
                      spellCheck={false}
                    />
                    <span className="field-hint">
                      When set, only people with these email domains can create their own account.
                      LetzMailmail.dev and custom domains stay allowed.
                    </span>
                  </label>
                </div>

                {domainCounts.length > 0 && (
                  <div className="workspace-domain-list">
                    <span className="workspace-domain-list-label">People by email domain</span>
                    <div className="workspace-domain-chips">
                      {domainCounts.map((entry) => (
                        <span key={entry.domain} className="workspace-domain-chip">
                          <strong>@{entry.domain}</strong>
                          <small>
                            {entry.c} {entry.c === 1 ? 'account' : 'accounts'}
                          </small>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            </div>

            <div className="admin-col workspace-col-side">
              <section className="admin-card workspace-card">
                <div className="admin-card-head">
                  <div>
                    <h2>Defaults &amp; safety</h2>
                    <p>Starting limits and protections applied across the workspace.</p>
                  </div>
                </div>

                <div className="workspace-fields">
                  <div className="field">
                    <span className="field-label">Default storage per person</span>
                    <label className="check-line">
                      <input
                        type="checkbox"
                        checked={useSystemQuota}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setUseSystemQuota(checked);
                          setFormError(null);
                          if (!checked && !quotaInput.trim()) {
                            setQuotaInput(
                              quotaBytesToGbInput(null, data.effectiveDefaultQuota)
                            );
                          }
                        }}
                        disabled={busy}
                      />
                      <span>
                        <strong>Use system default</strong>
                        <small>{formatBytes(data.systemDefaultQuota)} per person</small>
                      </span>
                    </label>
                    {!useSystemQuota && (
                      <span className="field-control workspace-quota-input">
                        <HardDrive size={17} />
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0.001"
                          max="1024"
                          step="0.5"
                          value={quotaInput}
                          onChange={(event) => {
                            setQuotaInput(event.target.value);
                            setFormError(null);
                          }}
                          placeholder={quotaBytesToGbInput(null, data.systemDefaultQuota)}
                          disabled={busy}
                          aria-label="Default storage quota in GB"
                        />
                        <span className="field-suffix">GB</span>
                      </span>
                    )}
                    <span className={!useSystemQuota && quota.error ? 'field-hint is-error' : 'field-hint'}>
                      {!useSystemQuota && quota.error
                        ? quota.error
                        : `People without a personal quota can store ${formatBytes(effectivePreview)} each, including Trash.`}
                    </span>
                  </div>

                  <div className="workspace-option-list">
                    <label className="check-line workspace-check-card">
                      <input
                        type="checkbox"
                        checked={allowRegistration}
                        onChange={(event) => setAllowRegistration(event.target.checked)}
                        disabled={busy}
                      />
                      <span>
                        <strong>Allow self sign-up</strong>
                        <small>
                          People can create their own LetzMail account from the login page.
                        </small>
                      </span>
                    </label>

                    <label className="check-line workspace-check-card">
                      <input
                        type="checkbox"
                        checked={securityNotifications}
                        onChange={(event) => setSecurityNotifications(event.target.checked)}
                        disabled={busy}
                      />
                      <span>
                        <strong>Security notifications</strong>
                        <small>
                          Alert administrators about failed sign-ins and security activity.
                        </small>
                      </span>
                    </label>
                  </div>

                  <label className="field workspace-undo-field">
                    <span className="field-label">Undo send window</span>
                    <span className="field-control workspace-quota-input">
                      <Clock size={17} />
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={30}
                        step={1}
                        value={undoSeconds}
                        onChange={(event) => {
                          setUndoSeconds(event.target.value);
                          setFormError(null);
                        }}
                        disabled={busy}
                        aria-label="Undo send window in seconds"
                      />
                      <span className="field-suffix">seconds</span>
                    </span>
                    <span className="field-hint">
                      0–30 seconds. The default hold before an email leaves LetzMail, giving everyone
                      a moment to undo.
                    </span>
                  </label>
                </div>
              </section>
            </div>
          </div>

          {formError && (
            <div className="form-error workspace-form-error" role="alert">
              {formError}
            </div>
          )}

          <div className="workspace-save-row">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                applySettings(data);
                setError(null);
              }}
              disabled={busy}
            >
              Reset changes
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {saving ? <Spinner size={15} /> : <Save size={15} />}
              {saving ? 'Saving…' : 'Save workspace settings'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
