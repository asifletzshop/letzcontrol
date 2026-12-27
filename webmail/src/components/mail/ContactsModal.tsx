import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { AtSign, Pencil, Plus, Search, Trash2, UserRound, X } from 'lucide-react';
import { Modal } from '../Modal';
import { EmptyState, Spinner } from '../Feedback';
import { useToast } from '../Toast';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '../../lib/api';
import type { Contact } from '../../lib/types';
import { cx } from '../../lib/utils';

interface ContactsModalProps {
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError || err instanceof Error) return err.message;
  return 'Something went wrong. Please try again.';
}

const EMPTY = { name: '', email: '', note: '' };

export function ContactsModal({ open, onClose, onChanged }: ContactsModalProps) {
  const { toast } = useToast();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Contact | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet<{ contacts: Contact[] }>('/mail/contacts');
      setContacts(data.contacts);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setFormOpen(false);
    setEditing(null);
    setForm(EMPTY);
    setFormError(null);
    void load();
  }, [open, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.note.toLowerCase().includes(q)
    );
  }, [contacts, query]);

  const startAdd = () => {
    setEditing(null);
    setForm(EMPTY);
    setFormError(null);
    setFormOpen(true);
  };

  const startEdit = (contact: Contact) => {
    setEditing(contact);
    setForm({ name: contact.name, email: contact.email, note: contact.note });
    setFormError(null);
    setFormOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const email = form.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      setFormError('Enter a valid email address.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        const result = await apiPatch<{ contact: Contact }>(`/mail/contacts/${editing.id}`, {
          name: form.name.trim(),
          email,
          note: form.note.trim(),
        });
        setContacts((list) => list.map((c) => (c.id === editing.id ? result.contact : c)));
        toast('Contact updated.', { tone: 'success' });
      } else {
        const result = await apiPost<{ contact: Contact }>('/mail/contacts', {
          name: form.name.trim(),
          email,
          note: form.note.trim(),
        });
        setContacts((list) => [...list, result.contact].sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)));
        toast('Contact added.', { tone: 'success' });
      }
      setFormOpen(false);
      setEditing(null);
      setForm(EMPTY);
      onChanged?.();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (contact: Contact) => {
    if (deletingId != null) return;
    setDeletingId(contact.id);
    try {
      await apiDelete(`/mail/contacts/${contact.id}`);
      setContacts((list) => list.filter((c) => c.id !== contact.id));
      if (editing?.id === contact.id) {
        setFormOpen(false);
        setEditing(null);
      }
      toast('Contact removed.', { tone: 'success' });
      onChanged?.();
    } catch (err) {
      toast(errorMessage(err), { tone: 'error' });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Modal open={open} onClose={() => (!saving ? onClose() : undefined)} size="lg" dismissible={!saving} labelledBy="contacts-title">
      <div className="settings-modal">
        <header className="dialog-head settings-head">
          <span className="dialog-icon">
            <UserRound size={19} />
          </span>
          <div>
            <h2 id="contacts-title">Contacts</h2>
            <p>Saved people show up first when you type a recipient, alongside recent correspondents.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} disabled={saving} aria-label="Close">
            <X size={18} />
          </button>
        </header>

        <div className="settings-body">
          <div className="contacts-toolbar">
            <div className="search-field contacts-search">
              <Search size={16} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search contacts"
                aria-label="Search contacts"
                spellCheck={false}
              />
              {query && (
                <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={14} />
                </button>
              )}
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={startAdd}>
              <Plus size={15} />
              Add contact
            </button>
          </div>

          {formOpen && (
            <form className="contact-form" onSubmit={submit}>
              <div className="account-form-head">
                <h3>{editing ? 'Edit contact' : 'New contact'}</h3>
                {!saving && (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setFormOpen(false);
                      setEditing(null);
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
              <div className="contact-form-grid">
                <label className="settings-field">
                  <span className="settings-label">Name</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={form.name}
                    onChange={(event) => setForm({ ...form, name: event.target.value })}
                    placeholder="Full name"
                    maxLength={80}
                    disabled={saving}
                    autoFocus
                  />
                </label>
                <label className="settings-field">
                  <span className="settings-label">Email</span>
                  <input
                    type="email"
                    className="settings-input"
                    value={form.email}
                    onChange={(event) => setForm({ ...form, email: event.target.value })}
                    placeholder="name@example.com"
                    maxLength={254}
                    disabled={saving}
                  />
                </label>
                <label className="settings-field contact-form-note">
                  <span className="settings-label">Note (optional)</span>
                  <input
                    type="text"
                    className="settings-input"
                    value={form.note}
                    onChange={(event) => setForm({ ...form, note: event.target.value })}
                    placeholder="Team, client, phone number…"
                    maxLength={500}
                    disabled={saving}
                  />
                </label>
              </div>
              {formError && (
                <div className="form-error" role="alert">
                  {formError}
                </div>
              )}
              <div className="dialog-actions">
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  {saving ? <Spinner size={14} /> : <Plus size={15} />}
                  {editing ? 'Save contact' : 'Add contact'}
                </button>
              </div>
            </form>
          )}

          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}

          {loading && contacts.length === 0 && (
            <div className="settings-loading">
              <Spinner size={18} />
              <span>Loading contacts…</span>
            </div>
          )}

          {!loading && !error && filtered.length === 0 && (
            <EmptyState
              icon={<AtSign size={24} />}
              title={query ? 'No matching contacts' : 'No saved contacts yet'}
              description={
                query
                  ? 'Try a different name or email address.'
                  : 'Add the people you email most often. Recent senders are suggested automatically too.'
              }
            >
              {!query && (
                <button type="button" className="btn btn-primary btn-sm" onClick={startAdd}>
                  <Plus size={15} />
                  Add contact
                </button>
              )}
            </EmptyState>
          )}

          {filtered.length > 0 && (
            <ul className="contact-list">
              {filtered.map((contact) => (
                <li key={contact.id} className={cx('contact-row', editing?.id === contact.id && 'is-active')}>
                  <span className="contact-avatar" aria-hidden="true">
                    {(contact.name || contact.email).slice(0, 1).toUpperCase()}
                  </span>
                  <div className="contact-info">
                    <strong>{contact.name || contact.email}</strong>
                    <span>{contact.email}</span>
                    {contact.note && <small>{contact.note}</small>}
                  </div>
                  <div className="contact-actions">
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      onClick={() => startEdit(contact)}
                      aria-label={`Edit ${contact.name || contact.email}`}
                      title="Edit"
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm icon-btn-danger"
                      onClick={() => void remove(contact)}
                      disabled={deletingId === contact.id}
                      aria-label={`Delete ${contact.name || contact.email}`}
                      title="Delete"
                    >
                      {deletingId === contact.id ? <Spinner size={14} /> : <Trash2 size={15} />}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="settings-foot dialog-actions">
          <span className="settings-foot-note">{contacts.length} {contacts.length === 1 ? 'contact' : 'contacts'} saved</span>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            Done
          </button>
        </footer>
      </div>
    </Modal>
  );
}
