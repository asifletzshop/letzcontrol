import { db, nowIso } from './db.js';

/**
 * Appends an entry to the audit log shown in the admin panel.
 * Actor details are denormalised so the log stays readable if the actor is
 * renamed or deleted later.
 */
export function logAudit({ actor, action, target = '', detail = '' }) {
  if (!action) return;
  try {
    db.prepare(
      `INSERT INTO audit_log (actor_id, actor_name, actor_email, action, target, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actor?.id ?? null,
      String(actor?.name || 'System').slice(0, 120),
      String(actor?.email || '').slice(0, 254),
      String(action).slice(0, 80),
      String(target || '').slice(0, 240),
      String(detail || '').slice(0, 500),
      nowIso()
    );
  } catch (err) {
    // Logging must never break the action that triggered it.
    console.error('[audit] failed to record entry:', err?.message || err);
  }
}
