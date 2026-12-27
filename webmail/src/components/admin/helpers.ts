import { ApiError } from '../../lib/api';

export const GB = 1024 ** 3;
export const MIN_QUOTA_BYTES = 1024 * 1024; // 1 MB
export const MAX_QUOTA_BYTES = 1024 * GB; // 1 TB

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Please try again.';
}

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*';

/** Generates a readable but strong random password (uses Web Crypto when available). */
export function generatePassword(length = 14): string {
  const values = new Uint32Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(values);
  } else {
    for (let i = 0; i < length; i += 1) values[i] = Math.floor(Math.random() * 0xffffffff);
  }
  let out = '';
  for (let i = 0; i < length; i += 1) out += PASSWORD_CHARS[values[i] % PASSWORD_CHARS.length];
  // Guarantee at least one character from each class so strict password rules pass.
  const required = ['A', 'a', '7', '!'];
  const chars = out.split('');
  required.forEach((ch, index) => {
    chars[index] = ch;
  });
  return chars.join('');
}

export function quotaGbToBytes(raw: string): { bytes: number | null; error: string | null } {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) {
    return { bytes: null, error: 'Enter a storage limit in GB, or tick “Use workspace default”.' };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    return { bytes: null, error: 'Enter a storage limit greater than zero.' };
  }
  const bytes = Math.round(value * GB);
  if (bytes < MIN_QUOTA_BYTES) {
    return { bytes: null, error: 'The smallest allowed quota is 1 MB (about 0.001 GB).' };
  }
  if (bytes > MAX_QUOTA_BYTES) {
    return { bytes: null, error: 'The largest allowed quota is 1024 GB.' };
  }
  return { bytes, error: null };
}

export function quotaBytesToGbInput(bytes: number | null, fallbackBytes: number): string {
  const gb = (bytes ?? fallbackBytes) / GB;
  return String(Number(gb.toFixed(3)));
}
