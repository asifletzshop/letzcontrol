const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function stripHtml(html) {
  return String(html || '')
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function textToHtml(text) {
  return escapeHtml(String(text || '').trim()).replace(/\r?\n/g, '<br>');
}

export function previewText(bodyText, max = 180) {
  const clean = String(bodyText || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function parseOneAddress(input) {
  const raw = String(input || '').trim();
  if (!raw) return { name: '', email: '' };
  const angle = raw.match(/^(.*?)<([^>]+)>$/);
  let name = '';
  let email = raw;
  if (angle) {
    name = angle[1].trim().replace(/^["']|["']$/g, '');
    email = angle[2].trim();
  }
  return { name, email: email.toLowerCase() };
}

export function parseAddressList(input) {
  let raw = '';
  if (Array.isArray(input)) {
    raw = input
      .map((item) => (typeof item === 'string' ? item : formatAddress(item)))
      .join(', ');
  } else {
    raw = String(input || '');
  }
  const parts = raw
    .split(/[,;\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const valid = [];
  const invalid = [];
  const seen = new Set();
  for (const part of parts) {
    const addr = parseOneAddress(part);
    if (!EMAIL_RE.test(addr.email) || addr.email.length > 254 || /[\r\n]/.test(addr.email)) {
      invalid.push(part);
      continue;
    }
    if (seen.has(addr.email)) continue;
    seen.add(addr.email);
    valid.push(addr);
  }
  return { valid, invalid };
}

export function formatAddress(addr) {
  if (!addr) return '';
  if (typeof addr === 'string') return addr;
  return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

export function addressesToJson(list) {
  return JSON.stringify((list || []).map((a) => ({ name: a.name || '', email: a.email })));
}

export function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function uniqueByEmail(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const addr of list || []) {
      const key = String(addr.email || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(addr);
    }
  }
  return out;
}

export function isEmail(value) {
  return EMAIL_RE.test(String(value || '').trim());
}
