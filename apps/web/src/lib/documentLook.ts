import { useLayoutEffect, useSyncExternalStore } from 'react';

/**
 * The document's colour mode:
 * - `dark`, the app's: neutral greys around #444, near middle grey enough that the eye
 *   doesn't misjudge exposure and saturation next to it, as it does next to black panels;
 * - `deep`, the entry pages' (landing page, sign-in, sign-up): the darker, slightly warm
 *   darkroom of before, dark mode with `DARK_COLORS`' second values over it;
 * - `light`, the landing page's and the legal pages' when the system is light.
 */
export type Look = 'dark' | 'deep' | 'light';

/**
 * Dark mode's colours that the `deep` look changes: [dark, deep]. Keys are semantic tokens
 * (`DEFAULT` for the token itself); `theme.ts` sets them as `_dark` and `_deep`.
 *
 * Dark: surfaces a few steps apart (page, panel, blocks, selected) and borders one step off
 * the panel, so blocks and fields read as such without hard edges. Text stays at ~9:1
 * (labels ~5:1, hints ~3.5:1) on the panel. Neutral: nothing tinted next to a photo.
 * Deep: the values dark mode had before (Chakra's, for its own tokens).
 */
export const DARK_COLORS = {
  'bg.DEFAULT': ['#3b3b3b', '#1b1a19'],
  'bg.subtle': ['#3f3f3f', '{colors.gray.950}'],
  'bg.panel': ['#444444', '#232120'],
  'bg.muted': ['#4c4c4c', '#2c2a28'],
  'bg.emphasized': ['#575757', '#3b3836'],
  // What's tied to a block of `panel` inside it (a mask fold's settings): a shade off it.
  'bg.nested.DEFAULT': ['#484848', '#292725'],
  // The same, standing out a little (a mask fold while the mask is on).
  'bg.nested.on': ['#4f4f4f', '#302e2b'],
  'fg.DEFAULT': ['#f0f0f0', '{colors.gray.50}'],
  'fg.muted': ['#bababa', '{colors.gray.400}'],
  'fg.subtle': ['#9c9c9c', '{colors.gray.500}'],
  'fg.error': ['{colors.red.300}', '{colors.red.400}'],
  'border.DEFAULT': ['#555555', '{colors.gray.800}'],
  'border.muted': ['#4d4d4d', '{colors.gray.900}'],
  'border.subtle': ['#474747', '{colors.gray.950}'],
  'border.emphasized': ['#666666', '{colors.gray.700}'],
  // The gray palette (Chakra's default for buttons, menus, tags…).
  'gray.fg': ['#e4e4e4', '{colors.gray.200}'],
  'gray.subtle': ['#4e4e4e', '{colors.gray.900}'],
  'gray.muted': ['#585858', '{colors.gray.800}'],
  'gray.emphasized': ['#636363', '{colors.gray.700}'],
  'gray.border': ['#555555', '{colors.gray.800}'],
  'gray.focusRing': ['#9c9c9c', '{colors.gray.400}'],
  // The accent's fills: a tint of the panel rather than a dark brown.
  'orange.subtle': ['#6c4e3a', '{colors.orange.900}'],
  'orange.muted': ['#7e5335', '{colors.orange.800}'],
} as const;

/** The CSS variable of a semantic colour token (`bg.nested.DEFAULT` → `--chakra-colors-bg-nested`). */
const cssVar = (token: string) => `--chakra-colors-${token.replace(/\.DEFAULT$/, '').replaceAll('.', '-')}`;

/** How long going between the entry pages' deep look and the app's dark takes. */
export const LOOK_FADE_MS = 600;

/**
 * Global CSS (theme): while the look changes between dark and deep (`data-look-fade`), the
 * document transitions the colours that differ, and everything reading them follows,
 * whatever mounts meanwhile. Other changes (to and from light) stay instant.
 */
export const LOOK_CSS = {
  'html[data-look-fade]': {
    transition: Object.keys(DARK_COLORS)
      .map((t) => `${cssVar(t)} ${LOOK_FADE_MS}ms ease`)
      .join(', '),
  },
};

/** Registers the colours that fade (`@property`): unregistered, a variable switches at once. */
export function registerLookColors() {
  for (const token of Object.keys(DARK_COLORS))
    try {
      CSS.registerProperty({ name: cssVar(token), syntax: '<color>', inherits: true, initialValue: 'transparent' });
    } catch {
      // Registered already (a hot reload), or a browser without it: the look switches at once.
    }
}

/**
 * Whether a look has been shown: the page the app opens on starts in its own, without a
 * fade. Set by the first look a page sets, or the first navigation (`main.tsx`).
 */
let shown = false;

/** Called when the app first moves to another page (`main.tsx`). */
export function markLookShown() {
  shown = true;
}

let fadeTimer: ReturnType<typeof setTimeout> | undefined;

function applyLook(mode: Look) {
  const html = document.documentElement;
  const dark = mode !== 'light';
  const deep = mode === 'deep';
  const wasDark = html.classList.contains('dark');
  const fade =
    shown &&
    dark &&
    wasDark &&
    html.classList.contains('deep') !== deep &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (fade) {
    html.dataset.lookFade = '';
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => delete html.dataset.lookFade, LOOK_FADE_MS + 100);
  }
  html.classList.toggle('dark', dark);
  html.classList.toggle('deep', deep);
  html.classList.toggle('light', !dark);
  html.style.colorScheme = dark ? 'dark' : 'light';
  shown = true;
}

/**
 * Sets the colour mode on the whole document (menus and popovers are portalled out of
 * the page), and puts back the app's (dark, as `index.html` starts) on leaving. Before the
 * page is drawn, so a page opened at its address starts in its own look.
 */
export function useDocumentLook(mode: Look) {
  useLayoutEffect(() => {
    applyLook(mode);
    return () => applyLook('dark');
  }, [mode]);
}

const LIGHT = '(prefers-color-scheme: light)';

/** The system's colour mode, following it when it changes: deep when dark (the entry pages' look). */
export function useSystemLook(): Look {
  return useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(LIGHT);
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    },
    () => (matchMedia(LIGHT).matches ? 'light' : 'deep'),
  );
}
