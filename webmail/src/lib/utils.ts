import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type { EmailAddress } from './types';

// ---------------------------------------------------------------------------
// Text & formatting
// ---------------------------------------------------------------------------

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  const rounded = i === 0 || value >= 100 ? Math.round(value) : Number(value.toFixed(1));
  return `${rounded} ${units[i]}`;
}

export function formatPercent(pct: number): string {
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatListTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
  if (diffDays <= 0) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return date.toLocaleDateString('en-US', { weekday: 'short' });
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatShortDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions =
    date.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
  return date.toLocaleDateString('en-US', opts);
}

export function formatFullDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDateLong(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

const AVATAR_PALETTE = [
  '#3454f5',
  '#0e9384',
  '#d9480f',
  '#7c3aed',
  '#c2255c',
  '#0b7285',
  '#b45309',
  '#4f46e5',
  '#0f766e',
  '#be123c',
];

export function avatarColorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function initialsFor(name: string, email?: string): string {
  const display = (name || email || '?').trim();
  const parts = display.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return display.slice(0, 2).toUpperCase();
}

export function addressLabel(addr: EmailAddress): string {
  if (addr.name && addr.name !== addr.email) return `${addr.name} <${addr.email}>`;
  return addr.email;
}

export function addressName(addr: EmailAddress): string {
  return addr.name || addr.email;
}

export function addressesToInput(list: EmailAddress[]): string {
  return list.map((a) => (a.name && !a.invalid ? `${a.name} <${a.email}>` : a.email)).join(', ');
}

export function recipientsSummary(list: EmailAddress[]): string {
  return list.map((a) => a.name || a.email).join(', ');
}

export function recipientNames(list: EmailAddress[], meEmail?: string): string {
  const names = list.map((a) => {
    if (meEmail && a.email.toLowerCase() === meEmail.toLowerCase()) return 'me';
    return a.name || a.email;
  });
  return names.join(', ');
}

// ---------------------------------------------------------------------------
// Recipient validation (matches the server rules closely enough for inline feedback)
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

function splitRecipientInput(value: string): string[] {
  return value
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function extractAddress(part: string): string {
  const angle = part.match(/<([^>]+)>\s*$/);
  return (angle ? angle[1] : part).trim();
}

export function firstInvalidRecipient(...fields: string[]): string | null {
  for (const field of fields) {
    for (const part of splitRecipientInput(field)) {
      const email = extractAddress(part);
      if (!EMAIL_RE.test(email) || email.length > 254) return part;
    }
  }
  return null;
}

export function hasAnyRecipient(...fields: string[]): boolean {
  return fields.some((field) => splitRecipientInput(field).length > 0);
}

// ---------------------------------------------------------------------------
// HTML sanitisation
// ---------------------------------------------------------------------------

let purifyHookInstalled = false;

function ensurePurifyHook() {
  if (purifyHookInstalled) return;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (!(node instanceof Element)) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'a') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
    if (tag === 'img') {
      node.setAttribute('loading', 'lazy');
      node.setAttribute('referrerpolicy', 'no-referrer');
    }
    // Inline styles are allowed for nice email layouts, but strip values that
    // could be used to break out of the reading pane.
    const style = node.getAttribute('style');
    if (style && /(expression\s*\(|javascript:|@import|behavior\s*:|-moz-binding|position\s*:\s*(fixed|sticky|absolute))/i.test(style)) {
      node.removeAttribute('style');
    }
  });
  purifyHookInstalled = true;
}

const PURIFY_CONFIG = {
  ADD_ATTR: ['target'],
  FORBID_TAGS: [
    'style',
    'script',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'meta',
    'link',
    'base',
  ],
  FORBID_ATTR: ['id', 'name', 'class', 'autofocus'],
};

export function sanitizeRichHtml(html: string): string {
  ensurePurifyHook();
  return DOMPurify.sanitize(html || '', PURIFY_CONFIG) as unknown as string;
}

export function renderMarkdown(markdown: string): string {
  ensurePurifyHook();
  const raw = marked.parse(markdown || '', { async: false, gfm: true, breaks: true }) as string;
  return DOMPurify.sanitize(raw, PURIFY_CONFIG) as unknown as string;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export function fileExtension(name: string): string {
  const base = name.trim();
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase().slice(0, 8);
}

export function baseName(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function triggerDownload(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
