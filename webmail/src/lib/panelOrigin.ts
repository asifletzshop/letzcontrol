import type { User } from './types';

/**
 * Where the control panel lives FOR THIS ADMIN, in priority order:
 *  1. the origin cookie the SSO handoff set - exactly the address they
 *     opened the panel from (public IP, a tunnel's localhost, a hostname);
 *  2. the configured PANEL_ORIGIN from the session payload;
 *  3. derived from this page (same host, the panel's port).
 * The embedded control-panel menu and frames use it, so the panel always
 * loads on an origin where this admin's browser session already exists.
 */
export function panelOriginFor(user?: User | null): string {
  try {
    const match = document.cookie.match(/(?:^|;\s*)letz_panel_origin=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  } catch {
    /* unreadable cookie - fall through */
  }
  if (user?.panelOrigin) return user.panelOrigin;
  return `${window.location.protocol}//${window.location.hostname}:2087`;
}
