export type Theme = 'light' | 'dark';

const THEME_KEY = 'letz.theme';

export function readTheme(): Theme {
  try {
    /* Dark unless the reader has chosen light.
     *
     * Nothing writes the default - saveTheme runs only when the toggle is
     * used - so this is a true default rather than a value that was stored
     * once and frozen: it applies to everyone who has not chosen, and a
     * choice made before or after this change is still honoured. */
    return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    /* private mode: the same default, applied for this session only */
    return 'dark';
  }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function saveTheme(theme: Theme) {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* private mode — the theme still applies for this session */
  }
}

export function initTheme() {
  applyTheme(readTheme());
}
