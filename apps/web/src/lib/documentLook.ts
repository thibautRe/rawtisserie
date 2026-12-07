import { useEffect, useSyncExternalStore } from 'react';

export type Look = 'dark' | 'light';

/**
 * Sets the colour mode on the whole document (menus and popovers are portalled out of
 * the page), and puts back the app's (dark, as `index.html` starts) on leaving.
 */
export function useDocumentLook(mode: Look) {
  useEffect(() => {
    const html = document.documentElement;
    html.classList.toggle('dark', mode === 'dark');
    html.classList.toggle('light', mode === 'light');
    html.style.colorScheme = mode;
    return () => {
      html.classList.add('dark');
      html.classList.remove('light');
      html.style.colorScheme = 'dark';
    };
  }, [mode]);
}

const LIGHT = '(prefers-color-scheme: light)';

/** The system's colour mode, following it when it changes. */
export function useSystemLook(): Look {
  return useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(LIGHT);
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    },
    () => (matchMedia(LIGHT).matches ? 'light' : 'dark'),
  );
}
